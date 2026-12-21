import brittle from 'brittle'
import createTestnet from '@hyperswarm/testnet'
import ReadyResource from 'ready-resource'
import Hyperswarm from 'hyperswarm'
import BlindPeer from 'blind-peer'
import BlindRelay from 'blind-relay'
import BlindPushGateway from 'blind-push-gateway'
import ProtomuxRpcRouter from 'protomux-rpc-router'
import HyperDHT from 'hyperdht'
import b4a from 'b4a'
import HypercoreStorage from 'hypercore-storage'
import Corestore from 'corestore'
import { Duplex, Readable } from 'streamx'
import crypto from 'hypercore-crypto'

import { Network } from '../../src/network/index.js'
import { Database } from '../../src/database/index.js'
import { wrap } from '../../src/database/envelope.js'
import { Identity } from '../../src/identity/index.js'
import { Invite } from '../../src/pairing/invite.js'
import { sealJoin } from '../../src/pairing/index.js'
import { spec } from '../fixtures/spec/index.js'

export let test = brittle

export function partition(part, count) {
  const selected = select(brittle, part, count)
  test = selected.test
  return selected.names
}

// Brittle configures timeouts per process. A shared worker needs one default per file.
export function select(define, part, count) {
  const names = []
  let timeout
  return { names, test: Object.assign(register, define, { configure }) }

  function configure(options) {
    if (Object.keys(options).some((key) => key !== 'timeout')) {
      throw new Error('Only timeout can be configured in a shared worker')
    }
    if (names.length) throw new Error('Configure the timeout before registering tests')
    timeout = options.timeout
  }

  function register(name, options, run) {
    const index = names.length
    names.push(name)
    if (index % count !== part) return
    if (typeof options === 'function') return define(name, { timeout }, options)
    return define(name, { timeout, ...options }, run)
  }
}

export function once(emitter, event, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), timeout)
    emitter.once(event, (...args) => {
      clearTimeout(timer)
      resolve(args.length === 1 ? args[0] : args)
    })
  })
}

export function randomTopic() {
  const topic = b4a.alloc(32)
  for (let i = 0; i < 32; i++) topic[i] = Math.floor(Math.random() * 256)
  return topic
}

// ─── stream helpers ───────────────────────────────────────────────────────

// Two streamx Duplex streams piped end-to-end. Writes on one push on the other.
export function pair() {
  let a, b
  a = new Duplex({
    write(data, cb) {
      b.push(data)
      cb(null)
    }
  })
  b = new Duplex({
    write(data, cb) {
      a.push(data)
      cb(null)
    }
  })
  return [a, b]
}

export function streamFromChunks(chunks) {
  let i = 0
  return new Readable({
    read(cb) {
      if (i >= chunks.length) this.push(null)
      else this.push(chunks[i++])
      cb(null)
    }
  })
}

export async function streamToBuffer(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return b4a.concat(chunks)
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

// ─── storage helpers ──────────────────────────────────────────────────────

// what every primitive shares: ready opens it and close closes it, each once however often called
export async function lifecycle(t, primitive) {
  const seen = { ready: 0, close: 0 }
  primitive.on('ready', () => seen.ready++)
  primitive.on('close', () => seen.close++)
  t.ok(primitive instanceof ReadyResource, 'a ready resource')
  t.is(primitive.opened, false, 'not open before ready')
  await Promise.all([primitive.ready(), primitive.ready()])
  t.is(primitive.opened, true, 'open once ready')
  await primitive.ready()
  await Promise.all([primitive.close(), primitive.close()])
  t.is(primitive.closed, true, 'closed once closed')
  await primitive.close()
  t.alike(seen, { ready: 1, close: 1 }, 'each once')
}

export async function makeStore(t, { columnFamilies = [] } = {}) {
  const dir = await t.tmp()
  const root = new HypercoreStorage(dir, columnFamilies.length ? { columnFamilies } : undefined)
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

// ─── network helpers ──────────────────────────────────────────────────────

export async function makeTestnet(t, size = 3) {
  const net = await createTestnet(size)
  t.teardown(() => net.destroy(), { order: 100 })
  return net
}

export async function makeNet(t, testnet, opts = {}) {
  const store = opts.store || (await makeStore(t)).store
  const net = new Network({ bootstrap: testnet.bootstrap, ...opts, store })
  await net.ready()
  t.teardown(() => net.close().catch(() => {}), { order: 1 })
  return net
}

export async function makePair(t, testnet) {
  const [a, b] = await Promise.all([makeNet(t, testnet), makeNet(t, testnet)])
  return { a, b }
}

export async function makeDHT(t, testnet, opts = {}) {
  const dht = new HyperDHT({ bootstrap: testnet.bootstrap, ...opts })
  await dht.fullyBootstrapped()
  t.teardown(() => dht.destroy(), { order: 90 })
  return dht
}

// a device that cannot be reached directly: firewalled, never a DHT node, no LAN shortcut, no holepunch
export async function makeUnreachableDHT(t, testnet) {
  const dht = await makeDHT(t, testnet, { ephemeral: true, quickFirewall: false })
  const connect = dht.connect.bind(dht)
  dht.connect = (key, opts = {}) =>
    connect(key, { ...opts, localConnection: false, holepunch: () => false })
  const createServer = dht.createServer.bind(dht)
  dht.createServer = (opts, onconnection) =>
    createServer({ ...opts, holepunch: false, shareLocalAddress: false }, onconnection)
  return dht
}

export async function connectPair(t, a, b, topic = randomTopic()) {
  const da = a.join(topic)
  const db = b.join(topic)
  await Promise.all([da.flush(), db.flush()])
  await Promise.all([waitForConnection(a), waitForConnection(b)])
  t.teardown(() => Promise.all([da.destroy(), db.destroy()]).catch(() => {}), { order: 2 })
  return { da, db, topic }
}

export function waitForConnection(net, timeout = 30000) {
  return waitFor(
    async () => {
      for (const stream of net.connections) {
        if (stream.destroying || !(await stream.flush())) continue
        if (!stream.destroying && net.connections.has(stream)) return stream
      }
    },
    { timeout }
  )
}

export function within(promise, ms) {
  const { promise: late, resolve } = Promise.withResolvers()
  const timer = setTimeout(resolve, ms, null)
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

export async function waitFor(fn, options = {}) {
  if (!options || typeof options !== 'object') throw new Error('Expected waitFor options')
  const { timeout = 15000, interval } = options
  const deadline = Date.now() + timeout
  let delay = 5
  while (Date.now() < deadline) {
    const value = await fn()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, interval ?? delay))
    delay = Math.min(delay * 2, 50)
  }
  throw new Error(
    `timeout (${timeout}ms) waiting for: ${String(fn).replace(/\s+/g, ' ').trim().slice(0, 120)}`
  )
}

export function collect(stream, n, { timeout = 15000 } = {}) {
  const batches = []
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`collect: ${batches.length}/${n} batches`)),
      timeout
    )
    stream.on('data', (batch) => {
      batches.push(batch)
      if (batches.length >= n) {
        clearTimeout(timer)
        resolve(batches)
      }
    })
    stream.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

export function replay(batches) {
  const map = new Map()
  for (const { changes, reset } of batches) {
    if (reset) map.clear()
    for (const { prev, next } of changes) {
      const id = (next || prev).id
      if (next) map.set(id, next)
      else map.delete(id)
    }
  }
  return map
}

// ─── blind-peer mirror (real, in-process) ─────────────────────────────────

export async function makeMirror(t, testnet, opts) {
  return (await makeBlindPeer(t, testnet, opts)).publicKey
}

export async function makeBlindPeer(t, testnet, opts = {}) {
  const swarm = new Hyperswarm({ bootstrap: testnet.bootstrap })
  const dir = await t.tmp()
  const mirror = new BlindPeer(dir, { swarm, ...opts })
  await mirror.listen()
  t.teardown(
    async () => {
      try {
        await mirror.close()
      } catch {}
      try {
        await swarm.destroy()
      } catch {}
    },
    { order: 80 }
  )
  return mirror
}

// the blind-relay server services/relay runs, without its abuse caps
export async function makeRelay(t, testnet) {
  const dht = await makeDHT(t, testnet, { ephemeral: false, firewalled: false })
  const relay = new BlindRelay.Server({ createStream: (opts) => dht.createRawStream(opts) })
  const server = dht.createServer((socket) => {
    socket.on('error', () => {})
    relay.accept(socket, { id: socket.remotePublicKey }).on('error', () => {})
  })
  await server.listen()
  t.teardown(
    async () => {
      await server.close()
      await relay.close()
    },
    { order: 80 }
  )
  return { publicKey: server.publicKey, port: dht.address().port, stats: relay.stats }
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

// the mirror holds every block of what joiners need: the writer core, the bootstrap core and each view
export async function waitForMirrored(db) {
  const cores = [db.bee.local, db.bee.bootstrap, ...db.bee.views()].map((c) =>
    db.store.get({ key: c.key })
  )
  await Promise.all(cores.map((c) => c.ready()))
  try {
    await waitFor(() =>
      cores.every((c) => c.peers.some((p) => p.remoteContiguousLength >= c.length))
    )
  } finally {
    await Promise.all(cores.map((c) => c.close()))
  }
}

export async function fetch(...args) {
  const f = globalThis.fetch || (await import('bare-fetch')).default
  return f(...args)
}

// a database on its own network, joined to its topic
export async function makePeer(t, testnet, { topic, presence, mirrors, after = {}, ...opts } = {}) {
  const { store } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const identity = opts.identity || new Identity()
  await identity.ready()
  const network = new Network({ bootstrap: testnet.bootstrap, store, presence, mirrors })
  await network.ready()
  topic ??= identity.topic
  const discovery = network.join(topic)
  await discovery.flush()
  const errors = []
  const db = new Database({
    store,
    identity,
    network,
    spec,
    encryptionKey: Identity.randomBytes(32),
    onerror: (err) => errors.push(err),
    ...opts
  })
  for (const [name, fn] of Object.entries(after)) db.after(name, fn)
  await db.ready()
  t.teardown(
    async () => {
      await db.close().catch(() => {})
      await discovery.destroy().catch(() => {})
      await network.close().catch(() => {})
    },
    { order: 5 }
  )
  return { db, store, identity, network, discovery, topic, errors }
}

// genesis names the first member at any rank, and `members` beside it: the only batch that may
export async function withRole(t, role, { members = [], after = {}, ...opts } = {}) {
  const { store } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const identity = new Identity()
  await identity.ready()
  const db = new Database({
    store,
    identity,
    spec,
    encryptionKey: Identity.randomBytes(32),
    ...opts
  })
  for (const [name, fn] of Object.entries(after)) db.after(name, fn)
  await db.ready()
  t.teardown(() => db.close().catch(() => {}), { order: 5 })
  const ts = Date.now()
  const member = {
    id: identity.id,
    key: db.writerKey,
    role,
    name: 'me',
    createdAt: ts,
    updatedAt: ts
  }
  await db.write([
    ['add-writer', db._admission(db.writerKey, ts)],
    ['add-member', member],
    ...members.map((m) => ['add-member', { createdAt: ts, updatedAt: ts, ...m }])
  ])
  return { db, identity }
}

// b joins a's database as Pairing.join does, from its own core, once it holds the invite;
// resolves once a admitted it
export async function admit(a, b, role = 'member') {
  const invite = Invite.create({ key: a.key, address: a.address })
  const id = b4a.toHex(invite.id)
  const stamp = await a.write([['add-invite', { id, role, createdAt: Date.now() }]])
  await waitFor(async () => (await b.get('invites', id)).data)
  const payload = sealJoin(invite, b.identity, b.writerKey, crypto.randomBytes(32))
  const op = b.spec.dispatch.encode(`@${b.ns}/join`, payload)
  await b.bee.append(wrap(stamp, op), { optimistic: true })
  await waitFor(async () => (await a.get('members', b.identity.id)).data)
}

// a modified peer: what it writes skips the dry run and reaches the log as it is
export function unchecked(db) {
  db._dryRun = async (ops) => ({
    changed: true,
    wrapped: ops.map(([op, payload]) =>
      wrap(db.version, db.spec.dispatch.encode(`@${db.ns}/${op}`, payload))
    )
  })
}
