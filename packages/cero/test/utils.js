import fs from 'fs'
import path from 'path'
import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import HyperDHT from 'hyperdht'
import PulseServer from 'hypertracker/server'

import { Database } from '@cero-base/core/database'
import { Identity } from '@cero-base/core/identity'

import { Context } from '../src/contexts/context.js'

import {
  makePeer,
  makeTestnet,
  admit,
  randomTopic,
  waitFor
} from '../../core/test/helpers/index.js'

import { spec } from './fixtures/spec/index.js'
import { spec as app } from './fixtures/app-spec/index.js'
import { STATUS, cero } from '../src/index.js'
import { get, open, invite, accept } from '../src/operators/index.js'

async function device(t, testnet, name, { ontrace, ...opts } = {}) {
  const { db, identity, network } = await makePeer(t, testnet, opts)
  if (!opts.key) await db.bootstrap({ name })
  const device = {
    network,
    ready: () => network.ready(),
    suspend: () => network.suspend(),
    resume: () => network.resume(),
    close: () => network.close()
  }
  const ctx = new Context(name, { device, identity, database: db }, { ontrace, onerror: t.fail })
  await ctx.ready()
  return { ctx, db, network }
}

async function joined(t, launch = {}) {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap, ...launch }
  const alice = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const { me: bob, ctx: theirs } = await member(t, room, opts)
  return { alice, bob, room, theirs, opts }
}

// one more member of `room`: invited, asked, let in
async function member(t, room, opts) {
  const me = await cero(await t.tmp(), spec, opts)
  const joining = open(me.team, { invite: await invite(room, { confirm: true }) })
  await accept(
    room,
    await waitFor(async () => (await get(room.requests, { status: STATUS.ASKING })).data[0])
  )
  return { me, ctx: await joining }
}

// a device of `me` linked in `dir`: invited, asked, let in
async function second(me, dir, opts) {
  const opening = cero(dir, spec, { ...opts, invite: await invite(me) })
  const request = await waitFor(
    async () => (await get(me.requests, { status: STATUS.ASKING })).data[0]
  )
  await accept(me, request)
  return opening
}

// the first rows a watch hands, then it stops
async function first(stream) {
  const [{ data }] = await new Promise((resolve) => stream.once('data', (...args) => resolve(args)))
  stream.destroy()
  return data
}

export { fetch, makeGateway, makeBlindPeer, observe } from '../../core/test/helpers/index.js'
export { first, makeTestnet, admit, randomTopic, waitFor, spec, device, joined, member, second }

export async function onDisk(dir, bytes) {
  for (const entry of await fs.promises.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = await fs.promises.readFile(path.join(entry.parentPath, entry.name))
    if (file.includes(bytes)) return true
  }
  return false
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

export function waitForConnection(net, timeout) {
  return waitUntil(() => net.connections.size > 0, timeout, 100)
}

// the invites of the joins not settled yet, as the rows of `me.team` list them
export async function joinsOf(me) {
  const rows = []
  for (const status of [STATUS.ASKING, STATUS.JOINING]) {
    rows.push(...(await get(me.team, { status })).data)
  }
  return rows.map((row) => row.invite)
}

// a join waiting on the room's confirm invites, read the way an app reads it; `after` skips one
export function nextRequest(room, after = null) {
  return waitUntil(async () => {
    const { data } = await get(room.requests, { status: STATUS.ASKING })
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
  return cero.open(team, { invite }).catch((err) => err)
}

export async function statusIn(database, id) {
  return (await database.getMember(id))?.status ?? null
}

export async function keysOf(database, id) {
  return (await database.getMember(id))?.keys ?? { removed: [], standing: [] }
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

// a cero instance in its own directory
export async function ceroOpen(t, opts = {}) {
  const testnet = opts.testnet || (await makeTestnet(t))
  const dir = await t.tmp()
  const me = await cero(dir, app, { bootstrap: testnet.bootstrap, ...opts })
  t.teardown(() => me.close().catch(() => {}), { order: 5 })
  return { me, dir, testnet }
}

// `count` handles rows added to a root in one transaction, rooms it holds and never opened: their ids
export async function addHandles(me, count, from = 0, type = 'team') {
  const ids = []
  const ts = Date.now()
  await me.database.tx(async (tx) => {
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

export async function openHandle(t, opts = {}) {
  const { identity = null, key = null, spec: given = app, name, opts: more = {}, ...rest } = opts
  const testnet = opts.testnet || (await makeTestnet(t))
  const phrase = identity ? identity.toPhrase() : undefined
  const launch = {
    bootstrap: testnet.bootstrap,
    name,
    phrase,
    ...more,
    ...rest,
    testnet: undefined
  }
  const me = await cero(await t.tmp(), given, launch)
  t.teardown(() => me.close().catch(() => {}), { order: 5 })
  return {
    me,
    store: me.device.storage.store,
    identity: me.identity,
    net: me.device.network,
    testnet
  }
}
