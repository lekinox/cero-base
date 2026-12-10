import ReadyResource from 'ready-resource'
import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import HypercoreStorage from 'hypercore-storage'
import Corestore from 'corestore'
import createTestnet from '@hyperswarm/testnet'
import BlindPeer from 'blind-peer'
import BlindPushGateway from 'blind-push-gateway'
import ProtomuxRpcRouter from 'protomux-rpc-router'
import HyperDHT from 'hyperdht'
import PulseServer from 'hypertracker/server'

import { Network } from '@cero-base/core/network'
import { Database } from '@cero-base/core/database'
import { Identity } from '@cero-base/core/identity'
import { Mailbox } from '@cero-base/core/mailbox'

import { cero, get } from '../../src/index.js'
import { Handle } from '../../src/handle/index.js'
import { Local, box } from '../../src/local/index.js'
import { spec } from '../fixtures/spec/index.js'

export async function makeStore(t) {
  const dir = await t.tmp()
  const root = new HypercoreStorage(dir)
  await root.ready()
  const store = new Corestore(root, { manifestVersion: 2 })
  await store.ready()
  t.teardown(
    async () => {
      try {
        await store.close()
      } catch {}
      try {
        await root.close()
      } catch {}
    },
    { order: 50 }
  )
  return { store, root, dir }
}

export async function makeTestnet(t, size = 3) {
  const net = await createTestnet(size)
  t.teardown(() => net.destroy(), { order: 100 })
  return net
}

// the store its handle opens from, as cero() gives it: mailbox cores and a join live there
export async function makeNet(t, testnet, identity = null, store = null) {
  store ??= (await makeStore(t)).store
  const opts = { bootstrap: testnet.bootstrap, store }
  if (identity) opts.identity = identity
  const net = new Network(opts)
  await net.ready()
  t.teardown(() => net.close().catch(() => {}), { order: 1 })
  return net
}

// a real blind-peer mirror, in process
export async function makeMirror(t, testnet, opts = {}) {
  const mirror = new BlindPeer(await t.tmp(), { bootstrap: testnet.bootstrap, ...opts })
  await mirror.listen()
  t.teardown(() => mirror.close().catch(() => {}), { order: 80 })
  return mirror
}

// a push gateway whose push service only records what it would send
export async function makeGateway(t, testnet) {
  const dht = new HyperDHT({ bootstrap: testnet.bootstrap })
  const router = new ProtomuxRpcRouter()
  const sent = []
  const gateway = new BlindPushGateway(dht, router, { send: async (message) => sent.push(message) })
  await gateway.ready()
  t.teardown(
    async () => {
      try {
        await gateway.close()
      } catch {}
      try {
        await dht.destroy()
      } catch {}
    },
    { order: 80 }
  )
  return { key: gateway.publicKey, sent }
}

// a pulse service, in process: started again on its storage, it keeps its key
export async function makePulse(t, testnet) {
  const storage = await t.tmp()
  const service = {
    key: null,
    server: null,
    dht: null,
    async start() {
      service.dht = new HyperDHT({ bootstrap: testnet.bootstrap })
      service.server = new PulseServer(storage, { dht: service.dht })
      await service.server.ready()
      service.key = service.server.publicKey
    },
    async stop() {
      await service.server.close()
      await service.dht.destroy()
    }
  }
  await service.start()
  t.teardown(() => service.stop().catch(() => {}), { order: 80 })
  return service
}

// resolves once the mirror stores the whole core posted to `referrer`
export async function holds(mirror, referrer) {
  const key = await new Promise((resolve) => {
    const onadd = (record) => {
      if (!record.referrer || !b4a.equals(record.referrer, referrer)) return
      mirror.off('add-core', onadd)
      resolve(record.key)
    }
    mirror.on('add-core', onadd)
  })
  const core = mirror.store.get({ key })
  await core.ready()
  await waitUntil(() => core.length > 0 && core.contiguousLength === core.length)
  await core.close()
}

export async function waitForConnection(net, timeout = 30000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (net.connections.size > 0) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('timeout waiting for connection')
}

// the invites of the joins not settled yet, as the rows of `me.team` list them
export async function joinsOf(me) {
  const rows = []
  for (const state of ['asking', 'joining']) rows.push(...(await get(me.team, { state })).data)
  return rows.map((row) => row.invite)
}

// a join waiting on the room's confirm invites, read the way an app reads it; `after` skips one
export function nextRequest(room, after = null) {
  return waitUntil(async () => {
    const { data } = await get(room.requests, { admitted: false })
    return data.find((r) => r.id !== after?.id) || null
  })
}

// a join through `invite` by `root`, where it runs, whose device opens the room with its keys and
// claims its seat only once `first` ran and its own view shows its writer refused; `team` is the
// ref as the app holds it
export async function refusedAtClaim(t, root, team, invite, first) {
  const { claim } = Database.prototype
  t.teardown(() => void (Database.prototype.claim = claim))
  Database.prototype.claim = async function (opts) {
    if (this.identity.id === root.id) {
      await first()
      const id = hid.encode(this.writerKey)
      await waitUntil(() => this.view.get(`@${this.ns}/refusals`, { id }))
    }
    return claim.call(this, opts)
  }
  return cero.open(team, invite).catch((err) => err)
}

export async function waitUntil(fn, timeout = 30000, step = 50) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const v = await fn()
    if (v) return v
    await new Promise((r) => setTimeout(r, step))
  }
  throw new Error(
    `timeout (${timeout}ms) waiting for: ${String(fn).replace(/\s+/g, ' ').trim().slice(0, 120)}`
  )
}

/**
 * Drain a live snapshot stream with one continuous reader, matching each snapshot
 * against `expected` in order: a function is invoked with the snapshot (custom
 * assertions), anything else is deep-compared via `t.alike`. Resolves once the
 * queue empties. One `for await` never detaches mid-stream — repeated `once('data')`
 * does, which races streamx and drops emissions.
 *
 * @param {object} t
 * @param {import('streamx').Readable} stream
 * @param {Array<object | ((snap: object) => void)>} expected
 * @returns {Promise<void>}
 */
export function observe(t, stream, expected) {
  const queue = expected.slice()
  return (async () => {
    try {
      for await (const snap of stream) {
        const check = queue.shift()
        if (typeof check === 'function') check(snap)
        else t.alike(snap, check)
        if (queue.length === 0) break
      }
    } catch {}
  })()
}

export class FakeStore extends ReadyResource {
  constructor(refs = {}) {
    super()
    this.refs = refs
    this.calls = []
  }

  async _open() {}
  async _close() {}

  record(op, name, arg) {
    const call = { op, name, arg }
    this.calls.push(call)
    return call
  }

  put(name, row) {
    return this.record('put', name, row)
  }
  set(name, row) {
    return this.record('set', name, row)
  }
  get(name, q) {
    return this.record('get', name, q)
  }
  del(name, id) {
    return this.record('del', name, id)
  }
  watch(name, q) {
    this.record('watch', name, q)
    return { on() {}, once() {}, destroy() {} }
  }
  call(name, d) {
    return this.record('call', name, d)
  }
}

export async function fetch(...args) {
  const f = globalThis.fetch || (await import('bare-fetch')).default
  return f(...args)
}

// a cero instance in its own directory
export async function ceroOpen(t, opts = {}) {
  const testnet = opts.testnet || (await makeTestnet(t))
  const dir = await t.tmp()
  const me = await cero(dir, spec, { bootstrap: testnet.bootstrap, ...opts })
  t.teardown(() => me.close().catch(() => {}), { order: 5 })
  return { me, dir, testnet }
}

// `count` handles rows added to a root in one transaction, rooms it holds and never opened: their ids
export async function addHandles(me, count, from = 0, type = 'team') {
  const ids = []
  const ts = Date.now()
  await me.store.tx(async (tx) => {
    for (let i = from; i < from + count; i++) {
      const key = Identity.randomBytes(32)
      const id = hid.encode(key)
      ids.push(id)
      await tx.call('add-handle', {
        id,
        type,
        key,
        encryptionKey: Identity.randomBytes(32),
        name: `room ${i}`,
        createdAt: ts + i,
        updatedAt: ts + i
      })
    }
  })
  return ids
}

// a bare root handle and its device store on their own network, bootstrapped unless it opens a key
export async function openHandle(t, opts = {}) {
  const { store } = await makeStore(t)
  const identity = opts.identity || new Identity()
  await identity.ready()
  const testnet = opts.testnet || (await makeTestnet(t))
  const net = await makeNet(t, testnet, null, store)
  const discovery = net.join(identity.topic)
  await discovery.flush()
  const local = new Local(null, spec, { store })
  await local.ready()
  const mailbox = new Mailbox({
    network: net,
    inbox: box(local.store, 'inbox'),
    outbox: box(local.store, 'outbox'),
    onerror: (err) => me._onerror(err)
  })
  const me = new Handle({ store, identity, network: net, mailbox, spec, local, ...opts })
  await me.ready()
  if (!opts.key) await me.store.bootstrap({ name: opts.name || null })
  t.teardown(
    async () => {
      await me.close().catch(() => {})
      await discovery.destroy().catch(() => {})
    },
    { order: 5 }
  )
  return { me, store, identity, net, testnet, discovery }
}
