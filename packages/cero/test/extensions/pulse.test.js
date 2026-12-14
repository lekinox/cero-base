import test from 'brittle'
import path from 'path'
import { fileURLToPath } from 'url'
import process from 'process'
import EventEmitter from 'events'
import { spawn } from 'child_process'
import b4a from 'b4a'
import crypto from 'hypercore-crypto'
import HyperDHT from 'hyperdht'
import PulseClient from 'hypertracker/client'
import { cero } from '../../src/index.js'
import { pulse } from '../../src/extensions/index.js'
import {
  get,
  put,
  open,
  close,
  leave,
  invite,
  watch,
  suspend,
  resume,
  rotate,
  set,
  del
} from '../../src/operators/index.js'
import { makeTestnet, makePulse, makeBlindPeer, waitFor, spec as plain } from '../utils.js'
import { spec } from '../fixtures/pulse-spec/index.js'

test.configure({ timeout: 90000 })

// how a member signs for a room on the service, as anyone reading the source can
const [NS] = crypto.namespace('cero/bump', 1)
const here = path.dirname(fileURLToPath(import.meta.url))
const CLOSE = path.join(here, '..', 'fixtures', 'pulse-close.js')

function until(fn, timeout = 30000) {
  return waitFor(fn, { timeout })
}

// a wake nobody serves is given up after this long here, so a test of one need not sit out ten seconds
const WAIT = 3000

// a device of its own identity, running pulse alone: a room it lets go of closes at once
async function device(t, testnet, service, { dir, ...opts } = {}) {
  dir ??= await t.tmp()
  // what its setup gives back, to suspend its link to the service alone
  const extension = pulse(service.key, { wait: WAIT })
  let following = null
  const setup = async (me) => (following = await extension.setup(me))
  const me = await cero(dir, spec, {
    bootstrap: testnet.bootstrap,
    extensions: [{ ...extension, setup }],
    handles: { idle: 0 },
    ...opts
  })
  t.teardown(() => me.close().catch(() => {}), { order: 5 })
  // what it heard, as an app reads it: a row of the table whose `heard` moved
  const events = new Map()
  me.on('pulse', (id, heard) => events.set(id, heard))
  const pulses = []
  const rows = watch(me.local.pulses, { changes: true })
  rows.on('error', () => {})
  rows.on('data', ({ changes, reset }) => {
    for (const { prev, next } of reset ? [] : changes) {
      if (next && next.heard !== prev?.heard) pulses.push({ id: next.id, heard: next.heard })
    }
  })
  t.teardown(() => rows.destroy(), { order: 4 })
  // every room opened, by a wake or the app, told to `opens` as it is
  const loads = []
  const opens = new EventEmitter()
  const opening = me.shared._opening.bind(me.shared)
  me.shared._opening = (type, kind, opts) => {
    loads.push(opts.id)
    const loading = opening(type, kind, opts)
    loading.then(
      (opened) => opens.emit('open', opened),
      () => {}
    )
    return loading
  }
  return { me, dir, pulses, events, rows, loads, opens, following }
}

// a write from another device landed in `id` at `after` or later
function pulsed(peer, id, after) {
  return until(
    () => peer.events.get(id) >= after && peer.pulses.find((p) => p.id === id && p.heard >= after)
  )
}

async function row(peer, ctx) {
  return (await get(peer.me.local.pulses, ctx.id)).data
}

// as many devices follow one room on the service
function followed(service, count) {
  return until(() => [...service.server.subs.values()].some((subs) => subs.size >= count))
}

async function join(b, ctx) {
  const joined = await open(b.me.team, { invite: await invite(ctx) })
  await until(() => joined.database.writable)
  return joined
}

// `b` follows the room, holds all `a` wrote in it and heard of it, and `a` applied all `b` wrote, before it closes the room
async function settle(b, ctx, joined) {
  await until(() => row(b, ctx))
  const after = Date.now()
  await put(ctx.messages, { text: 'hello' })
  await until(async () => (await get(joined.messages)).data.length === 1)
  await pulsed(b, ctx.id, after)
  const { writerKey, length } = joined.database
  await until(async () => ((await ctx.database.bee.system.get(writerKey))?.length ?? 0) >= length)
  await close(joined)
}

async function scene(t, opts) {
  const testnet = await makeTestnet(t)
  const service = await makePulse(t, testnet)
  const a = await device(t, testnet, service)
  const b = await device(t, testnet, service, opts)
  const ctx = await open(a.me.team, { name: 'clinic' })
  const joined = await join(b, ctx)
  await followed(service, 2)
  await settle(b, ctx, joined)
  return { testnet, service, a, b, ctx }
}

async function client(t, testnet, service) {
  const dht = new HyperDHT({ bootstrap: testnet.bootstrap })
  const member = new PulseClient(service.key, { dht })
  t.teardown(async () => {
    await member.close()
    await dht.destroy()
  })
  return member
}

// the key a member signs a room's times with, before any rotation
function signer(ctx) {
  return crypto.keyPair(crypto.hash([NS, ctx.database.encryptionKey]))
}

// the window of the last write a device told has closed, with room for a late timer
function quiet(peer, ctx) {
  return until(async () => Date.now() > (await row(peer, ctx)).told + 300)
}

// `a` holds `n` rooms `b` joined, holds all of and closed, and a client signs as a member
async function many(t, n) {
  const testnet = await makeTestnet(t)
  const service = await makePulse(t, testnet)
  const a = await device(t, testnet, service)
  const b = await device(t, testnet, service)
  const contexts = []
  const joins = []
  for (let i = 0; i < n; i++) {
    contexts.push(await open(a.me.team, { name: `room ${i}` }))
    joins.push(await join(b, contexts[i]))
  }
  const subs = () => [...service.server.subs.values()]
  await until(() => subs().length === n && subs().every((s) => s.size === 2))
  for (let i = 0; i < n; i++) await settle(b, contexts[i], joins[i])
  return { testnet, service, a, b, contexts, member: await client(t, testnet, service) }
}

// a's announces are held, as if they had not reached the service yet
function hold(service) {
  const { server } = service
  const announce = server.announce.bind(server)
  const held = []
  server.announce = (m, channel) => held.push({ m, channel }) && Promise.resolve(false)
  return {
    held,
    // the one telling of `room`'s time from `a`, once told
    told: (peer, ctx, after) =>
      until(async () => {
        const { told } = await row(peer, ctx)
        return told >= after && held.find((h) => h.m.announce.bump === told)
      }),
    release: async (...some) => {
      server.announce = announce
      for (const { m, channel } of some) await announce(m, channel)
    }
  }
}

// as many devices follow a key
function following(service, { publicKey }) {
  return service.server.subs.get(b4a.toHex(publicKey))?.size ?? 0
}

// the key a member signs a room's times with at an epoch
function epochKey(ctx, epoch) {
  const entry = ctx.database.keyring.all().find((e) => e.epoch === epoch)
  return crypto.keyPair(crypto.hash([NS, entry.entropy]))
}

// what a device holds of a room once no other device can serve it
async function texts(peer, id) {
  const ctx = await open(peer.me.team, { id })
  const { data } = await get(ctx.messages)
  await close(ctx)
  return data.map((m) => m.text)
}

test('a room closed here is brought up to date when another device writes in it', async (t) => {
  const { a, b, ctx } = await scene(t)
  const after = Date.now()
  await put(ctx.messages, { text: 'dinner at 8?' })
  await pulsed(b, ctx.id, after)
  await a.me.close()
  t.alike(await texts(b, ctx.id), ['hello', 'dinner at 8?'])
})

test('pulse refreshes only the room that changed', async (t) => {
  const testnet = await makeTestnet(t)
  const service = await makePulse(t, testnet)
  const { me, following } = await device(t, testnet, service)
  const first = await open(me.team, { name: 'first' })
  const second = await open(me.team, { name: 'second' })
  await until(() => following._tracks.size === 2)
  const seen = []
  const rotate = following._rotate.bind(following)
  following._rotate = (track, row) => {
    seen.push(row.id)
    return rotate(track, row)
  }
  await set(me.handles, { id: first.id, name: 'renamed' })
  await until(() => seen.includes(first.id))
  await set(me.handles, { id: first.id, name: 'changed again' })
  await until(() => seen.filter((id) => id === first.id).length >= 2)
  t.absent(seen.includes(second.id))
  const { data } = await get(me.handles, first.id)
  following._changes.push({ reset: true, changes: [{ prev: null, next: data }] })
  await until(() => !following._tracks.has(second.id))
  t.ok(following._tracks.has(first.id), 'a reset keeps only the rooms in the rebuilt view')
})

test('a write missed while the device was off reaches it when it starts again', async (t) => {
  const { testnet, service, a, b, ctx } = await scene(t)
  await b.me.close()
  const after = Date.now()
  await put(ctx.messages, { text: 'while you were out' })
  const again = await device(t, testnet, service, { dir: b.dir })
  await pulsed(again, ctx.id, after)
  await a.me.close()
  t.alike(await texts(again, ctx.id), ['hello', 'while you were out'])
})

test('writes in a room made here, before its row was read, are told', async (t) => {
  const testnet = await makeTestnet(t)
  const service = await makePulse(t, testnet)
  const { me } = await device(t, testnet, service)
  const after = Date.now()
  const ctx = await open(me.team, { name: 'clinic' })
  const { publicKey } = signer(ctx)
  await until(async () => (await service.server.lookup(publicKey))?.bumped >= after)
  t.pass('the service holds them')
})

test('writes, opens and closes go on while the service is down, and it catches up once back', async (t) => {
  const { service, a, b, ctx } = await scene(t)
  await service.stop()
  const { id } = ctx
  await close(ctx)
  const reopened = await open(a.me.team, { id })
  const after = Date.now()
  await put(reopened.messages, { text: 'down' })
  await service.start()
  await pulsed(b, id, after)
  await a.me.close()
  t.alike(await texts(b, id), ['hello', 'down'])
})

test('a write told as the connection went down is told again on the next one', async (t) => {
  const { service, a, b, ctx } = await scene(t)
  const { stats } = service.server
  await quiet(a, ctx)
  // Drain earlier announcements so only a retry can wake b.
  const { told: last } = await row(a, ctx)
  await until(async () => (await row(b, ctx)).since >= last)
  const before = stats.onannounceCount
  // the service drops it, as a connection that died unnoticed does
  service.server.announce = async () => false
  const after = Date.now()
  await put(ctx.messages, { text: 'lost on the way' })
  await until(() => stats.onannounceCount > before)
  await quiet(a, ctx)
  await service.stop()
  await service.start()
  await pulsed(b, ctx.id, after)
  await a.me.close()
  t.alike(await texts(b, ctx.id), ['hello', 'lost on the way'])
})

test("a write told the same ms as another device's is told again", async (t) => {
  const { testnet, service, a, ctx } = await scene(t)
  const keyPair = signer(ctx)
  const other = await client(t, testnet, service)
  const { server } = service
  const announce = server.announce.bind(server)
  const held = []
  let mine = 0
  server.announce = (m, channel) => {
    if (mine && m.announce.bump === mine && !held.some((h) => h.channel === channel)) {
      return announce(m, channel)
    }
    held.push({ m, channel })
    return Promise.resolve(false)
  }
  const after = Date.now()
  await put(ctx.messages, { text: 'mine' })
  mine = await until(async () => {
    const { told } = await row(a, ctx)
    return told >= after && held.some((h) => h.m.announce.bump === told) && told
  })
  const { channel } = held.find((h) => h.m.announce.bump === mine)
  // the other device's lands first, at the same time: this one's is dropped
  other.announce(keyPair, { bump: mine })
  const stored = async () => (await server.lookup(keyPair.publicKey))?.bumped
  await until(async () => (await stored()) === mine)
  await until(() => held.some((h) => h.channel === channel && h.m.announce.bump > mine))
  for (const h of held) if (h.channel === channel) await announce(h.m, h.channel)
  t.ok((await stored()) > mine, 'told again, past it')
})

test('writes in a row are told at most once in 100 ms, the last once the window closes', async (t) => {
  const { service, a, b, ctx } = await scene(t)
  await quiet(a, ctx)
  const { server } = service
  const announce = server.announce.bind(server)
  let dropped = 0
  // the first is lost: only the one after the window tells of the last writes
  server.announce = (m, channel) => (dropped++ ? announce(m, channel) : Promise.resolve(false))
  const after = Date.now()
  for (let i = 0; i < 10; i++) await put(ctx.messages, { text: `#${i}` })
  const took = Date.now() - after
  await pulsed(b, ctx.id, after)
  t.ok(dropped <= Math.ceil(took / 100) + 1, `${dropped} told for 10 writes in ${took} ms`)
})

test('a write told just before the app stopped, on a link that dropped it, is told again at the next start', async (t) => {
  const { testnet, service, a, b, ctx } = await scene(t)
  await quiet(a, ctx)
  // Drain earlier announcements so only a retry can wake b.
  const { told: last } = await row(a, ctx)
  await until(async () => (await row(b, ctx)).since >= last)
  const { server } = service
  const announce = server.announce.bind(server)
  const before = server.stats.onannounceCount
  server.announce = async () => false
  const after = Date.now()
  await put(ctx.messages, { text: 'lost on the way' })
  await until(() => server.stats.onannounceCount > before)
  await a.me.close()
  server.announce = announce
  const back = await device(t, testnet, service, { dir: a.dir })
  await open(back.me.team, { id: ctx.id })
  await pulsed(b, ctx.id, after)
  await back.me.close()
  t.ok((await texts(b, ctx.id)).includes('lost on the way'))
})

test('a device not in the room cannot wake it', async (t) => {
  const { testnet, service, a, b, ctx } = await scene(t)
  const stranger = await client(t, testnet, service)
  // all a stranger can know of the room: its id, which is its key, and its topic
  const bump = Date.now() + 30000
  const keys = [ctx.database.key, ctx.database.discoveryKey].map((k) =>
    crypto.keyPair(crypto.hash([NS, k]))
  )
  for (const keyPair of keys) stranger.announce(keyPair, { bump })
  const kept = async ({ publicKey }) => (await service.server.lookup(publicKey))?.bumped === bump
  await until(async () => (await kept(keys[0])) && (await kept(keys[1])))
  const after = Date.now()
  await put(ctx.messages, { text: 'from a member' })
  await pulsed(b, ctx.id, after)
  t.ok((await row(b, ctx)).since < bump, 'woken by the member, never by the stranger')
  t.ok((await row(a, ctx)).since < bump)
})

test("the device's own time, kept by the service, wakes nothing after a restart", async (t) => {
  const { testnet, service, a, b, ctx } = await scene(t)
  const after = Date.now()
  await put(ctx.messages, { text: 'mine' })
  await pulsed(b, ctx.id, after)
  const key = signer(ctx)
  await close(ctx)
  await a.me.close()
  const again = await device(t, testnet, service, { dir: a.dir })
  await followed(service, 2)
  // the service answers a later subscription after this one's
  const probe = await client(t, testnet, service)
  let back = false
  probe.on('announce', () => (back = true))
  probe.subscribe(key.publicKey, { since: 0 })
  await until(() => back)
  t.alike(again.loads, [], 'no wake for it')
})

test('heard never moves on a write made here', async (t) => {
  const { a, b, ctx } = await scene(t)
  await close(b.me)
  // An earlier remote write can still be waiting for its local pulse row to be saved.
  const track = a.following._tracks.get(ctx.id)
  await until(async () => !track.again && (await row(a, ctx)).heard === track.heard)
  const { heard, told } = track
  await put(ctx.messages, { text: 'mine' })
  await until(async () => (await row(a, ctx)).told > told)
  t.is((await row(a, ctx)).heard, heard)
  t.absent(a.pulses.find((p) => p.heard > heard))
})

test('a room followed for the first time wakes nothing and tells nothing', async (t) => {
  const testnet = await makeTestnet(t)
  const service = await makePulse(t, testnet)
  const a = await device(t, testnet, service)
  const ctx = await open(a.me.team, { name: 'clinic' })
  const dir = await t.tmp()
  const opts = { bootstrap: testnet.bootstrap, extensions: [], handles: { idle: 0 } }
  const before = await cero(dir, spec, opts)
  const joined = await open(before.team, { invite: await invite(ctx) })
  await put(ctx.messages, { text: 'hello' })
  await until(async () => (await get(joined.messages)).data.length === 1)
  await before.close()
  const b = await device(t, testnet, service, { dir })
  await followed(service, 2)
  const probe = await client(t, testnet, service)
  let back = false
  probe.on('announce', () => (back = true))
  probe.subscribe(signer(ctx).publicKey, { since: 0 })
  await until(() => back)
  t.alike(b.loads, [], 'no wake for what the service kept')
  t.is((await row(b, ctx)).told, 0, 'nothing told')
  const after = Date.now()
  await put(ctx.messages, { text: 'next' })
  await pulsed(b, ctx.id, after)
})

test('a suspended device hears of a write once it resumes', async (t) => {
  const { service, a, b, ctx } = await scene(t)
  const followers = () => Math.max(...[...service.server.subs.values()].map((subs) => subs.size))
  await suspend(b.me)
  await until(() => followers() < 2)
  const after = Date.now()
  await put(ctx.messages, { text: 'while asleep' })
  const { publicKey } = signer(ctx)
  await until(async () => (await service.server.lookup(publicKey))?.bumped >= after)
  t.is(followers(), 1, 'asleep, it holds no connection to the service')
  await resume(b.me)
  // it connects again as it resumes, not when a retry comes round
  await until(() => b.pulses.find((p) => p.id === ctx.id && p.heard >= after), 3000)
  await a.me.close()
  t.alike(await texts(b, ctx.id), ['hello', 'while asleep'])
})

test('a write made while the network is suspended is told once it resumes', async (t) => {
  const { testnet, service, a, b, ctx } = await scene(t)
  await a.me.close()
  const again = await device(t, testnet, service, { dir: a.dir })
  const there = await open(again.me.team, { id: ctx.id })
  await followed(service, 2)
  // the network alone: storage still takes the write
  const { network } = again.me.device
  await again.following.suspend()
  await network.suspend()
  await until(() => [...service.server.subs.values()].every((subs) => subs.size < 2))
  const after = Date.now()
  await put(there.messages, { text: 'meanwhile' })
  await network.resume()
  again.following.resume()
  await pulsed(b, ctx.id, after)
  await again.me.close()
  t.ok((await texts(b, ctx.id)).includes('meanwhile'))
})

test('the last write of a window that closes with the network suspended is told once it resumes', async (t) => {
  const { testnet, service, a, b, ctx } = await scene(t)
  await a.me.close()
  const again = await device(t, testnet, service, { dir: a.dir })
  const there = await open(again.me.team, { id: ctx.id })
  await followed(service, 2)
  await put(there.messages, { text: 'one' })
  await put(there.messages, { text: 'two' })
  // Stop announcements before waiting for the network to drain.
  await again.following.suspend()
  await again.me.device.network.suspend()
  await until(async () => (await row(again, ctx)).owed)
  await again.me.device.network.resume()
  again.following.resume()
  await until(async () => !(await row(again, ctx)).owed)
  const { told } = await row(again, ctx)
  await until(async () => (await row(b, ctx)).since >= told)
  t.pass('b heard of the last one')
})

test('heard: the row of a room moves as a write from another device lands, and is kept over a restart', async (t) => {
  const { testnet, service, b, ctx } = await scene(t)
  const first = await row(b, ctx)
  t.ok(first.heard > 0, 'the write it heard of in the room')

  const after = Date.now()
  await put(ctx.messages, { text: 'news' })
  const stream = watch(b.me.local.pulses)
  await new Promise((resolve) =>
    stream.on('data', ({ data }) => {
      if (data.some((r) => r.id === ctx.id && r.heard >= after)) resolve()
    })
  )
  stream.destroy()
  t.pass('a watch of the table shows it, the room closed here')

  await b.me.close()
  const again = await device(t, testnet, service, { dir: b.dir })
  t.ok((await row(again, ctx)).heard >= after, 'kept over a restart')
})

test('an onerror that throws stops nothing', async (t) => {
  const { a, b, ctx } = await scene(t, {
    onerror: () => {
      throw new Error('onerror')
    }
  })
  for (const text of ['one', 'two']) {
    await quiet(a, ctx)
    const after = Date.now()
    await put(ctx.messages, { text })
    await pulsed(b, ctx.id, after)
  }
  t.pass('both heard')
})

test('writes from another device landing in a row are kept and told to the app at most once a second, the last as it ends', async (t) => {
  const { a, b, ctx } = await scene(t)
  const there = await open(b.me.team, { id: ctx.id })
  const start = b.pulses.length
  const after = Date.now()
  for (let i = 0; i < 20; i++) await put(ctx.messages, { text: `#${i}` })
  const wrote = Date.now()
  await pulsed(b, ctx.id, wrote)
  const took = Date.now() - after
  const told = b.pulses.slice(start).length
  t.ok(told <= Math.ceil(took / 1000) + 1, `${told} told for 20 writes landing in ${took} ms`)
  t.ok((await row(b, ctx)).heard >= wrote, 'the last kept')
  await close(there)
})

test('the last landing of a window is kept as the app closes', async (t) => {
  const { testnet, service, b, ctx } = await scene(t)
  const there = await open(b.me.team, { id: ctx.id })
  await until(() => Date.now() > b.pulses.at(-1).heard + 1500)
  const after = Date.now()
  await put(ctx.messages, { text: 'one' })
  await pulsed(b, ctx.id, after)
  const first = b.pulses.at(-1).heard
  await put(ctx.messages, { text: 'two' })
  await until(async () => (await get(there.messages)).data.length === 3)
  await b.me.close()
  const again = await device(t, testnet, service, { dir: b.dir })
  t.ok((await row(again, ctx)).heard > first, 'kept')
})

test('a room left is followed no more', async (t) => {
  const { service, b, ctx } = await scene(t)
  t.ok(await row(b, ctx), 'followed')
  await leave(await open(b.me.team, { id: ctx.id }))
  await until(async () => !(await row(b, ctx)))
  await until(() => [...service.server.subs.values()].every((subs) => subs.size < 2))
  t.pass('its row and its subscription are gone')
})

test('pulse: a key that is no key, or a spec built without it, is refused', async (t) => {
  const testnet = await makeTestnet(t)
  const service = await makePulse(t, testnet)
  const opts = { bootstrap: testnet.bootstrap }
  await t.exception(cero(await t.tmp(), spec, { ...opts, extensions: [pulse('nope')] }), /INVALID/)
  await t.exception(
    cero(await t.tmp(), plain, { ...opts, extensions: [pulse(service.key)] }),
    /INVALID/
  )
})

test('a start that runs once the private context began to close follows nothing', async (t) => {
  const testnet = await makeTestnet(t)
  const service = await makePulse(t, testnet)
  const { me } = await device(t, testnet, service)
  await me.close()
  t.is(await pulse(service.key).setup(me), null, 'nothing to hold')
})

test('a room followed since a start that heard nothing in it hears of a write made while the device was off', async (t) => {
  const testnet = await makeTestnet(t)
  const service = await makePulse(t, testnet)
  const a = await device(t, testnet, service)
  const ctx = await open(a.me.team, { name: 'clinic' })
  // joined while this device ran without pulse
  const dir = await t.tmp()
  const opts = { bootstrap: testnet.bootstrap, extensions: [], handles: { idle: 0 } }
  const before = await cero(dir, spec, opts)
  const joined = await open(before.team, { invite: await invite(ctx) })
  await put(ctx.messages, { text: 'hello' })
  await until(async () => (await get(joined.messages)).data.length === 1)
  await before.close()
  const b = await device(t, testnet, service, { dir })
  await until(() => row(b, ctx))
  await b.me.close()
  const after = Date.now()
  await put(ctx.messages, { text: 'while you were out' })
  const again = await device(t, testnet, service, { dir })
  await pulsed(again, ctx.id, after)
  await a.me.close()
  t.alike(await texts(again, ctx.id), ['hello', 'while you were out'])
})

test('a write that lands before its time arrives moves heard and wakes nothing', async (t) => {
  const { service, a, b, ctx } = await scene(t)
  const there = await open(b.me.team, { id: ctx.id })
  const holding = hold(service)
  const after = Date.now()
  await put(ctx.messages, { text: 'direct' })
  const told = await holding.told(a, ctx, after)
  await until(async () => (await get(there.messages)).data.some((m) => m.text === 'direct'))
  await pulsed(b, ctx.id, after)
  const loads = b.loads.length
  await holding.release(told)
  await until(async () => (await row(b, ctx)).since >= told.m.announce.bump)
  t.is(b.loads.length, loads, 'its time counts as brought up to date, no wake')
})

test('a room only a mirror holds the write of is brought up to date', async (t) => {
  const testnet = await makeTestnet(t)
  const service = await makePulse(t, testnet)
  const mirror = await makeBlindPeer(t, testnet)
  const opts = { mirrors: [mirror.publicKey] }
  const a = await device(t, testnet, service, opts)
  const b = await device(t, testnet, service, opts)
  const ctx = await open(a.me.team, { name: 'clinic' })
  const joined = await join(b, ctx)
  await followed(service, 2)
  await settle(b, ctx, joined)
  const holding = hold(service)
  const after = Date.now()
  await put(ctx.messages, { text: 'mirrored' })
  const told = await holding.told(a, ctx, after)
  const core = mirror.store.get({ key: ctx.database.writerKey })
  await core.ready()
  const { length } = ctx.database
  await until(() => core.contiguousLength >= length)
  await core.close()
  // its writer is gone as its time is told
  await a.me.close()
  await holding.release(told)
  await pulsed(b, ctx.id, after)
  t.ok(b.loads.includes(ctx.id), 'woken, the mirror its one source')
})

test('a write that lands as the device resumes is told', async (t) => {
  const { testnet, service, a, b, ctx } = await scene(t)
  // started again, it has told nothing in this run
  await a.me.close()
  const again = await device(t, testnet, service, { dir: a.dir })
  const there = await open(again.me.team, { id: ctx.id })
  await followed(service, 2)
  await suspend(again.me)
  const after = Date.now()
  const writing = put(there.messages, { text: 'good morning' })
  await resume(again.me)
  await writing
  await pulsed(b, ctx.id, after)
  await again.me.close()
  t.alike(await texts(b, ctx.id), ['hello', 'good morning'])
})

test('after wakes nobody served, a later write in another room is still woken', async (t) => {
  const { testnet, service, a, b, contexts, member } = await many(t, 5)
  await a.me.close()
  const done = new Map()
  b.opens.on('open', (opened) => opened.once('close', () => done.set(opened.id, true)))
  for (const ctx of contexts.slice(0, 4)) member.announce(signer(ctx), { bump: Date.now() + 1000 })
  await until(() => contexts.slice(0, 4).every((ctx) => done.get(ctx.id)))
  const back = await device(t, testnet, service, { dir: a.dir })
  const last = contexts[4]
  const there = await open(back.me.team, { id: last.id })
  await followed(service, 2)
  const after = Date.now()
  await put(there.messages, { text: 'later' })
  await pulsed(b, last.id, after)
})

test('a room whose wake nobody served is woken again by a newer time', async (t) => {
  const { a, b, contexts, member } = await many(t, 1)
  const [ctx] = contexts
  const key = signer(ctx)
  await a.me.close()
  const before = b.loads.length
  let closed = 0
  b.opens.on('open', (opened) => opened.once('close', () => closed++))
  member.announce(key, { bump: Date.now() + 1000 })
  await until(() => closed === 1)
  member.announce(key, { bump: Date.now() + 2000 })
  await until(() => closed === 2)
  t.is(b.loads.slice(before).length, 2, 'woken twice on one connection')
})

test('a write from another device that lands while the app holds the room counts as heard', async (t) => {
  const { testnet, service, a, b, ctx } = await scene(t)
  const key = signer(ctx)
  const { server } = service
  const announce = server.announce.bind(server)
  const held = []
  server.announce = (m, channel) => held.push({ m, channel }) && Promise.resolve(false)
  const after = Date.now()
  await put(ctx.messages, { text: 'later' })
  const told = await until(async () => {
    const { told } = await row(a, ctx)
    return told >= after && held.find((h) => h.m.announce.bump === told)
  })
  // no device serves it as its wake waits
  await a.me.close()
  server.announce = announce
  const woken = new Promise((resolve) =>
    b.opens.once('open', (opened) => opened.once('close', resolve))
  )
  await announce(told.m, told.channel)
  await woken
  const back = await device(t, testnet, service, { dir: a.dir })
  await open(back.me.team, { id: ctx.id })
  const mine = await open(b.me.team, { id: ctx.id })
  await until(async () => (await get(mine.messages)).data.some((m) => m.text === 'later'))
  const v = told.m.announce.bump
  await until(async () => (await row(b, ctx)).heard >= v)
  const loads = b.loads.length
  await service.stop()
  await service.start()
  await followed(service, 2)
  const probe = await client(t, testnet, service)
  let kept = false
  probe.on('announce', () => (kept = true))
  probe.subscribe(key.publicKey, { since: 0 })
  await until(() => kept)
  t.is(b.loads.length, loads, 'the next connection does not wake it for what it holds')
})

test('a clock that was ahead does not hold the time told ahead', async (t) => {
  const { testnet, service, a, b, ctx } = await scene(t)
  const key = signer(ctx)
  await a.me.close()
  // as a run with its clock ahead left it
  const ahead = Date.now() + 30000
  const before = await cero(a.dir, spec, { bootstrap: testnet.bootstrap, extensions: [] })
  const kept = (await get(before.local.pulses, ctx.id)).data
  await set(before.local.pulses, { ...kept, told: ahead })
  await before.close()
  const again = await device(t, testnet, service, { dir: a.dir })
  const there = await open(again.me.team, { id: ctx.id })
  const after = Date.now()
  await put(there.messages, { text: 'now' })
  await until(async () => (await row(again, ctx)).told >= after)
  const { told } = await row(again, ctx)
  t.ok(told < ahead, 'told at the time it is')
  await until(async () => (await service.server.lookup(key.publicKey))?.bumped === told)
  await pulsed(b, ctx.id, after)
})

test('a write owed, told below a time the service holds ahead of this clock, is told once more past it', async (t) => {
  const { testnet, service, a, ctx } = await scene(t)
  await quiet(a, ctx)
  await a.me.device.network.suspend()
  await a.following.suspend()
  await until(() => following(service, signer(ctx)) === 1)
  const kept = async () => (await service.server.lookup(signer(ctx).publicKey))?.bumped
  // told by a device with its clock ahead of this one's
  const ahead = Date.now() + 20000
  const member = await client(t, testnet, service)
  member.announce(signer(ctx), { bump: ahead })
  await until(async () => (await kept()) === ahead)
  await put(ctx.messages, { text: 'offline' })
  await until(async () => (await row(a, ctx)).owed)
  await a.me.device.network.resume()
  a.following.resume()
  await until(async () => (await kept()) > ahead)
  const { told } = await row(a, ctx)
  t.ok(told > ahead, 'told past it')
  // a later time is another device's: this one tells nothing for it
  const before = a.loads.length
  member.announce(signer(ctx), { bump: ahead + 1000 })
  await until(async () => a.loads.length > before || (await row(a, ctx)).since >= ahead + 1000)
  t.is((await row(a, ctx)).told, told, 'told once')
})

test('a wake that races a leave reports nothing and puts back no row', async (t) => {
  const errors = []
  const { b, ctx } = await scene(t, { onerror: (err) => errors.push(err) })
  // Hold the removal until the stale subscription has tried to wake the room.
  const late = Promise.withResolvers()
  const drop = b.following._drop.bind(b.following)
  b.following._drop = (id) => late.promise.then(() => drop(id))
  const load = b.me.shared._opening.bind(b.me.shared)
  let tried = null
  b.me.shared._opening = (...args) => (tried = load(...args))
  await leave(await open(b.me.team, { id: ctx.id }))
  await until(async () => !(await get(b.me.handles, ctx.id)).data)
  t.absent((await b.me.database.get('handles', ctx.id)).data?.encryptionKey, 'no key remains')
  tried = null
  await put(ctx.messages, { text: 'after the leave' })
  await until(() => !!tried)
  const woken = await tried.catch(() => null)
  if (woken && !woken.closed) await new Promise((resolve) => woken.once('close', resolve))
  late.resolve()
  await until(async () => !(await row(b, ctx)))
  t.alike(
    errors.map((err) => err.code),
    [],
    'no error for a room no longer its'
  )
})

test('a room left leaves nothing of its track behind, so nothing writes its row back', async (t) => {
  const { b, ctx } = await scene(t)
  const pulse = b.following
  const track = pulse._tracks.get(ctx.id)
  pulse._replays.add(track)
  pulse._unsure.add(ctx.id)
  await leave(await open(b.me.team, { id: ctx.id }))
  await until(() => !pulse._tracks.has(ctx.id))
  t.absent(pulse._replays.has(track), 'not among the replays')
  t.absent(pulse._unsure.has(ctx.id), 'nor among the unsure')
})

test('a time the service sends twice as a subscription opens wakes once', async (t) => {
  const { testnet, service, a, b, ctx } = await scene(t)
  await b.me.close()
  // the lookup of a new subscription waits for the announce the service takes meanwhile
  const { server } = service
  const lookup = server.lookup.bind(server)
  const announce = server.announce.bind(server)
  let release = null
  const taken = new Promise((resolve) => (release = resolve))
  server.lookup = async (key) => (await taken, lookup(key))
  server.announce = async (m, channel) => {
    const kept = await announce(m, channel)
    release()
    return kept
  }
  const again = await device(t, testnet, service, { dir: b.dir })
  await followed(service, 2)
  const after = Date.now()
  await put(ctx.messages, { text: 'twice' })
  await pulsed(again, ctx.id, after)
  await quiet(a, ctx)
  // A write that reaches the first open room needs no second wake.
  await until(() => !again.me.shared.byId(ctx.id))
  t.is(
    again.loads.filter((id) => id === ctx.id).length,
    1,
    'duplicate announcements share one wake'
  )
  const later = Date.now()
  await put(ctx.messages, { text: 'later' })
  await pulsed(again, ctx.id, later)
  t.is(again.loads.filter((id) => id === ctx.id).length, 2, 'one wake for each time')
})

test('a write of this device a reorder applies again is not told again', async (t) => {
  const { service, a, b, ctx } = await scene(t)
  await quiet(a, ctx)
  const { server } = service
  const announce = server.announce.bind(server)
  const told = []
  server.announce = (m, channel) => (told.push(m.announce.bump), announce(m, channel))
  const { writerKey, length } = ctx.database
  ctx.database.emit('apply', {
    op: 'add',
    name: 'messages',
    row: null,
    writerKey,
    length,
    seq: -1
  })
  const after = Date.now()
  await put(ctx.messages, { text: 'new' })
  await pulsed(b, ctx.id, after)
  await quiet(a, ctx)
  t.is(told.length, 1, 'the new write alone')
})

test('a write from another device a reorder applies again does not move heard', async (t) => {
  const { a, b, ctx } = await scene(t)
  const there = await open(b.me.team, { id: ctx.id })
  const after = Date.now()
  await put(ctx.messages, { text: 'one' })
  await pulsed(b, ctx.id, after)
  // its window and the one after it closed
  await until(() => Date.now() > b.pulses.at(-1).heard + 2500)
  const count = b.pulses.length
  const { writerKey, length } = ctx.database
  const again = Date.now()
  there.database.emit('apply', {
    op: 'add',
    name: 'messages',
    row: null,
    writerKey,
    length,
    seq: -1
  })
  await until(() => Date.now() > again + 1500)
  t.is(b.pulses.length, count, 'nothing heard')
  await close(there)
})

test('a time the service sends twice wakes once, and a wake nobody serves gives its notice up', async (t) => {
  const { testnet, service, b, ctx } = await scene(t)
  await b.me.close()
  // the lookup of a new subscription waits for the announce the service takes meanwhile
  const { server } = service
  const lookup = server.lookup.bind(server)
  const announce = server.announce.bind(server)
  // a time with no write behind it
  const bump = Date.now() + 1000
  let release = null
  const taken = new Promise((resolve) => (release = resolve))
  server.lookup = async (key) => (await taken, lookup(key))
  server.announce = async (m, channel) => {
    const kept = await announce(m, channel)
    if (m.announce.bump === bump) release()
    return kept
  }
  const again = await device(t, testnet, service, { dir: b.dir })
  let closed = 0
  again.opens.on('open', (opened) => opened.once('close', () => closed++))
  await followed(service, 2)
  const { heard } = await row(again, ctx)
  const member = await client(t, testnet, service)
  member.announce(signer(ctx), { bump })
  await until(() => closed === 1)
  await until(() => again.loads.length >= 1)
  t.is(again.loads.length, 1, 'one wake for it on this connection')
  await until(async () => (await row(again, ctx)).since >= bump)
  t.is((await row(again, ctx)).heard, heard, 'no connection brings it again, heard as it was')
})

test('a room whose write lands as its wake waits its turn is not woken', async (t) => {
  const { a, b, contexts, member } = await many(t, 5)
  const last = contexts[4]
  const start = b.loads.length
  let closed = 0
  b.opens.on('open', (opened) => opened.id !== last.id && opened.once('close', () => closed++))
  // four wakes with no write behind them hold every turn
  for (const ctx of contexts.slice(0, 4)) member.announce(signer(ctx), { bump: Date.now() + 1000 })
  await until(() => b.loads.length >= start + 4)
  const after = Date.now()
  await put(last.messages, { text: 'waits its turn' })
  await until(async () => (await row(a, last)).told >= after)
  // the app opens it meanwhile: the write lands
  const there = await open(b.me.team, { id: last.id })
  await pulsed(b, last.id, after)
  const loads = b.loads.filter((id) => id === last.id).length
  await until(() => closed === 4)
  t.is(b.loads.filter((id) => id === last.id).length, loads, 'no wake for it')
  await close(there)
})

test('the newest due is woken first', async (t) => {
  const { a, b, contexts, member } = await many(t, 6)
  const keys = contexts.map(signer)
  await a.me.close()
  const start = b.loads.length
  const at = Date.now() + 1000
  for (const key of keys.slice(0, 4)) member.announce(key, { bump: at })
  await until(() => b.loads.length >= start + 4)
  member.announce(keys[4], { bump: at + 1 })
  member.announce(keys[5], { bump: at + 2 })
  await until(() => b.loads.length >= start + 5)
  t.is(b.loads[start + 4], contexts[5].id, 'the newer of the two waiting')
})

test('of the rooms a connection brings as due, at most 32 are woken', async (t) => {
  const { testnet, service, a, b, contexts } = await many(t, 34)
  await b.me.close()
  const after = Date.now()
  for (const ctx of contexts) await put(ctx.messages, { text: 'while you were out' })
  await until(async () => {
    for (const ctx of contexts) if ((await row(a, ctx)).told < after) return false
    return true
  })
  const again = await device(t, testnet, service, { dir: b.dir })
  let open = 0
  again.opens.on('open', (child) => (open++, child.once('close', () => open--)))
  await until(() => again.events.size >= 32, 60000)
  await until(() => open === 0, 30000)
  t.is(new Set(again.loads).size, 32)
})

test('of thousands of rooms a connection brings as due 32 wake, the rest give their notice up, and the next brings none', async (t) => {
  const { testnet, service, b, ctx } = await scene(t)
  // Measure the replay queue without reading all 3,000 rows after each change.
  b.rows.destroy()
  const n = 3000
  // rows of handles this device holds no keys of: a wake of one ends at once
  const fake = []
  for (let i = 0; i < n; i++) {
    const handle = b4a.toHex(crypto.randomBytes(32))
    const encryptionKey = crypto.randomBytes(32)
    fake.push({
      id: handle,
      handle,
      type: 'team',
      key: null,
      name: null,
      encryptionKey,
      epochs: null
    })
  }
  const changes = fake.map((next) => ({ prev: null, next }))
  b.following._changes.push({ changes, reset: false })
  const signers = fake.map((f) => crypto.keyPair(crypto.hash([NS, f.encryptionKey])))
  const last = signers[n - 1]
  await until(() => following(service, last) === 1, 60000)
  // A pending notice for the real room would take one of the 32 wake slots.
  await until(async () => {
    const at = (await service.server.lookup(signer(ctx).publicKey))?.bumped
    return !at || (await row(b, ctx))?.since >= at
  })
  await b.me.device.network.suspend()
  await b.following.suspend()
  await until(() => following(service, last) === 0)
  const member = await client(t, testnet, service)
  const bump = Date.now()
  for (const s of signers) member.announce(s, { bump })
  await until(async () => (await service.server.lookup(last.publicKey))?.bumped === bump, 60000)
  const ids = new Set(fake.map((f) => f.handle))
  const woken = () => new Set(b.loads.filter((id) => ids.has(id)))
  // how long the event loop is held at most as they drain
  let longest = 0
  let tick = Date.now()
  const timer = setInterval(() => {
    longest = Math.max(longest, Date.now() - tick)
    tick = Date.now()
  }, 5)
  t.teardown(() => clearInterval(timer))
  const start = Date.now()
  await b.me.device.network.resume()
  b.following.resume()
  const given = async (f) => (await get(b.me.local.pulses, f.handle)).data?.since >= bump
  await until(() => given(fake[n - 1]), 60000)
  // the wake of a handle this device holds no keys of ends at once: each connection wakes it again
  const first = woken()
  for (const f of fake) if (!first.has(f.handle)) await until(() => given(f))
  const took = Date.now() - start
  clearInterval(timer)
  t.is(first.size, 32, 'woken')
  t.ok(longest < 500, `${n} drained in ${took} ms, the loop held ${longest} ms at most`)
  await b.me.device.network.suspend()
  await b.following.suspend()
  await until(() => following(service, last) === 0)
  await b.me.device.network.resume()
  b.following.resume()
  await until(() => following(service, last) === 1, 60000)
  const before = b.loads.length
  member.announce(signer(ctx), { bump: Date.now() + 1000 })
  await until(() => b.loads.slice(before).includes(ctx.id), 30000)
  t.alike(woken(), first, 'none of the others woken')
})

test('a write made offline after one told online wakes nothing here as the service sends the one told', async (t) => {
  const { a, b, ctx } = await scene(t)
  await quiet(a, ctx)
  // past a write from another device that landed lately, a time is no longer taken for it
  await until(async () => Date.now() > (await row(a, ctx)).heard + 5000)
  const { network } = a.me.device
  await a.following.suspend()
  await network.suspend()
  await put(ctx.messages, { text: 'offline' })
  await until(async () => (await row(a, ctx)).owed)
  const before = a.loads.length
  const after = Date.now()
  await network.resume()
  a.following.resume()
  await pulsed(b, ctx.id, after)
  t.is(a.loads.length, before, 'no wake for its own time')
})

test('a rotation after a removal moves the room to a key the removed member cannot sign for, and a device off meanwhile follows it there', async (t) => {
  const testnet = await makeTestnet(t)
  const service = await makePulse(t, testnet)
  const a = await device(t, testnet, service)
  const b = await device(t, testnet, service)
  const c = await device(t, testnet, service)
  const ctx = await open(a.me.team, { name: 'clinic' })
  const joined = await join(b, ctx)
  await close(await join(c, ctx))
  await followed(service, 3)
  await settle(b, ctx, joined)
  const old = signer(ctx)

  await b.me.close()
  await del(ctx.members, c.me.identity.id)
  const epochs = ctx.database.keyring.all()
  const fresh = crypto.keyPair(crypto.hash([NS, epochs[epochs.length - 1].entropy]))
  // the removed member alone may follow the old key until it next opens the room
  await until(() => following(service, fresh) === 1 && following(service, old) <= 1)
  t.pass('a follows the newest epoch, and not the old key')

  const again = await device(t, testnet, service, { dir: b.dir, handles: { idle: 16 } })
  await until(() => following(service, fresh) === 2)
  await again.following._tracks.get(ctx.id).saved
  t.is((await row(again, ctx)).epoch, 1, 'the new epoch is stored while the device stays open')
  t.ok(
    again.pulses.some((p) => p.id === ctx.id),
    'woken by the last time on the old key, it learned the epoch and moved'
  )

  // all the removed member can sign for is the old key
  const removed = await client(t, testnet, service)
  const bump = Date.now() + 30000
  removed.announce(old, { bump })
  await until(async () => (await service.server.lookup(old.publicKey))?.bumped === bump)
  const after = Date.now()
  await put(ctx.messages, { text: 'after the removal' })
  await pulsed(again, ctx.id, after)
  t.ok((await row(again, ctx)).since < bump, 'woken by the member, on the new key')
  t.ok((await row(a, ctx)).since < bump, 'never by the removed one')
})

test('two offline rotations: the device follows the latest key and keeps its epoch on disk', async (t) => {
  const { testnet, service, b, ctx } = await scene(t)
  const old = signer(ctx)
  await b.me.close()
  await rotate(ctx)
  await rotate(ctx)
  const fresh = epochKey(ctx, 2)
  await until(
    () =>
      following(service, fresh) === 1 &&
      following(service, old) === 0 &&
      following(service, epochKey(ctx, 1)) === 0
  )
  const again = await device(t, testnet, service, { dir: b.dir, handles: { idle: 16 } })
  await until(() => following(service, fresh) === 2)
  t.ok(again.loads.includes(ctx.id), 'woken on the key it held, it learned both and moved')
  t.is(again.following._tracks.get(ctx.id).epoch, 2, 'both rotations applied before close')
  await again.me.close()
  const offline = await device(t, testnet, service, { dir: b.dir, extensions: [] })
  t.is((await row(offline, ctx)).epoch, 2, 'saved before close, without Pulse running on reopen')
})

test('a rotation made while the service was down is told on the old key once it is back', async (t) => {
  const { testnet, service, b, ctx } = await scene(t)
  const old = signer(ctx)
  await b.me.close()
  await service.stop()
  await rotate(ctx)
  const fresh = epochKey(ctx, 1)
  await service.start()
  await until(() => following(service, fresh) === 1)
  await device(t, testnet, service, { dir: b.dir, handles: { idle: 16 } })
  await until(() => following(service, fresh) === 2)
  t.is(following(service, old), 0)
})

test('a write told on an old key is told again on the newest', async (t) => {
  const testnet = await makeTestnet(t)
  const service = await makePulse(t, testnet)
  const a = await device(t, testnet, service)
  const b = await device(t, testnet, service)
  const c = await device(t, testnet, service)
  const ctx = await open(a.me.team, { name: 'clinic' })
  const joined = await join(b, ctx)
  const seen = await join(c, ctx)
  await followed(service, 3)
  await settle(b, ctx, joined)
  await b.me.close()
  // Keep c online through rotation so it can later receive the replay.
  await rotate(ctx)
  const fresh = epochKey(ctx, 1)
  await until(() => following(service, fresh) === 2, 30000)
  await close(seen)
  await a.me.close()
  // b, on the old key, writes where nobody serves it the new one
  const again = await device(t, testnet, service, { dir: b.dir })
  const there = await open(again.me.team, { id: ctx.id })
  const after = Date.now()
  await put(there.messages, { text: 'on the old key' })
  await until(async () => (await row(again, ctx)).told >= after)
  const back = await device(t, testnet, service, { dir: a.dir })
  await open(back.me.team, { id: ctx.id })
  await pulsed(c, ctx.id, after)
  t.pass('told again on the new key once it learned it')
})

test('a device that joins after a rotation follows the newest key at once', async (t) => {
  const testnet = await makeTestnet(t)
  const service = await makePulse(t, testnet)
  const a = await device(t, testnet, service)
  const b = await device(t, testnet, service)
  const ctx = await open(a.me.team, { name: 'clinic' })
  await rotate(ctx)
  const fresh = epochKey(ctx, 1)
  await until(() => following(service, fresh) === 1)
  const joined = await join(b, ctx)
  // Admitting the new device can rotate the key again before both subscriptions arrive.
  await until(() => {
    const epoch = ctx.database.keyring.seq
    return epoch >= 1 && following(service, epochKey(ctx, epoch)) === 2
  })
  t.is(following(service, signer(ctx)), 0, 'nobody on the old key')
  await put(ctx.messages, { text: 'after the rotation' })
  await until(async () => (await get(joined.messages)).data.length === 1)
  t.pass('it reads what is written under the newest epoch')
})

test('a write made with no service and killed before it was told is told at the next start', async (t) => {
  const { testnet, service, a, b, ctx } = await scene(t)
  await a.me.close()
  await service.stop()
  const args = [
    CLOSE,
    a.dir,
    JSON.stringify(testnet.bootstrap),
    b4a.toHex(service.key),
    'owe',
    ctx.id
  ]
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise((resolve) =>
    child.stdout.on('data', (data) => b4a.toString(data).includes('owed') && resolve())
  )
  child.kill('SIGKILL')
  await new Promise((resolve) => child.on('exit', resolve))
  await service.start()
  const after = Date.now()
  const back = await device(t, testnet, service, { dir: a.dir })
  await open(back.me.team, { id: ctx.id })
  await pulsed(b, ctx.id, after)
  await back.me.close()
  t.ok((await texts(b, ctx.id)).includes('offline'))
})

// ms the process lives on after cero() closed or failed
async function outlives(t, testnet, mode, key) {
  const args = [CLOSE, await t.tmp(), JSON.stringify(testnet.bootstrap), b4a.toHex(key), mode, '-']
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] })
  let closed = 0
  child.stdout.on('data', (data) => b4a.toString(data).includes('closed') && (closed = Date.now()))
  await new Promise((resolve) => child.on('exit', resolve))
  t.ok(closed, 'closed')
  return Date.now() - closed
}

// the network's own caps hold a process up to ~750 ms past its close
const HELD = 1500

test('close leaves nothing to keep the process alive, the service up or down', async (t) => {
  const testnet = await makeTestnet(t)
  const service = await makePulse(t, testnet)
  for (const [mode, key] of [
    ['write', service.key],
    ['write', crypto.keyPair().publicKey],
    ['throw', crypto.keyPair().publicKey],
    ['wake', service.key]
  ]) {
    const ms = await outlives(t, testnet, mode, key)
    t.ok(ms < HELD, `${mode}: exited ${ms} ms after`)
  }
})

test('closing a room notifier preserves a pending announcement for the next launch', async (t) => {
  const { a, b, ctx, service, testnet } = await scene(t)
  const pulse = a.following
  const track = pulse._tracks.get(ctx.id)
  await quiet(a, ctx)
  await put(ctx.messages, { text: 'first' })
  // Hold the end of this window until shutdown, even on a slow test machine.
  clearTimeout(track.pace)
  await put(ctx.messages, { text: 'last' })
  t.ok(track.again, 'the last write is queued')
  await pulse.close()
  const stored = await row(a, ctx)
  t.ok(stored.owed, 'the next launch must announce it')
  await a.me.close()
  const again = await device(t, testnet, service, { dir: a.dir })
  await until(async () => !(await row(again, ctx)).owed)
  const { told } = await row(again, ctx)
  t.ok(told > stored.told, 'a new announcement was sent')
  await until(async () => (await row(b, ctx)).since >= told)
  t.pass('the other device heard it')
})

test('a notice during room shutdown reopens the room and delivers the write', async (t) => {
  const { service, a, b, ctx } = await scene(t)
  const room = await open(b.me.team, { id: ctx.id })
  const track = b.following._tracks.get(ctx.id)
  const stopped = Promise.withResolvers()
  const release = Promise.withResolvers()
  const shut = room.database.close.bind(room.database)
  room.database.close = async () => {
    await shut()
    stopped.resolve()
    await release.promise
  }

  const closing = close(room)
  const holding = hold(service)
  let after
  try {
    await stopped.promise
    after = Date.now()
    await put(ctx.messages, { text: 'during close' })
    const notice = await holding.told(a, ctx, after)
    await holding.release(notice)
    const bump = notice.m.announce.bump
    await until(() => track.seen >= bump)
    t.ok(track.since < bump, 'a closed database cannot have applied this write')
  } finally {
    release.resolve()
    await closing
  }
  await pulsed(b, ctx.id, after)
  t.alike(await texts(b, ctx.id), ['hello', 'during close'])
})

test('a newer notice holds an idle room through eviction until the write lands', async (t) => {
  const { testnet, service, a, b, ctx } = await scene(t, { handles: { idle: 1 } })
  const room = b.me.shared.byId(ctx.id)
  const track = b.following._tracks.get(ctx.id)
  const member = await client(t, testnet, service)
  const bump = Date.now() + 1000
  member.announce(signer(ctx), { bump })
  await until(() => track.seen >= bump)
  t.ok(track.since < bump, 'the previous write does not acknowledge the next one')

  const other = await open(b.me.team, { name: 'other' })
  await close(other)
  t.ok(b.me.shared.byId(ctx.id) === room && !room.closing, 'the room survived cache pressure')
  const after = Date.now()
  await put(ctx.messages, { text: 'newer' })
  await pulsed(b, ctx.id, after)
  await a.me.close()
  t.alike(await texts(b, ctx.id), ['hello', 'newer'])
})
