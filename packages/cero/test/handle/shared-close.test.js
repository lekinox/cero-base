import test from 'brittle'
import b4a from 'b4a'
import { discoveryKey } from 'hypercore-crypto'
import Corestore from 'corestore'
import ReadyResource from 'ready-resource'

import { open, invite, watch, put, get, leave, suspend, resume } from '../../src/lib/operators.js'
import { durations } from '../../src/handle/index.js'
import { follow, turns } from '../../src/handle/closed.js'
import { SERVED } from '../../src/lib/constants.js'
import { makeTestnet, openHandle, ceroOpen, waitUntil } from '../helpers/index.js'

test.configure({ timeout: 90000 })

// One device, one room, two holders (a screen and a background task). cero hands both the same handle; when one
// is done and closes it, the other must keep working
test('a room opened twice and closed once still works for the other holder', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  await a.me.store.bootstrap({ name: 'owner-root' })
  const made = await open(a.me.team, { name: 'clinic' })
  const id = made.id
  await made.close()

  const screen = await open(a.me.team, { id })
  const task = await open(a.me.team, { id })
  t.teardown(() => screen.close().catch(() => {}))
  await task.close()

  try {
    t.ok(await invite(screen, {}), 'the screen still makes a code')
  } catch (err) {
    t.fail(`the screen's room was closed under it: ${err.code}: ${err.message}`)
  }
})

// a device that keeps `keepOpen` rooms nobody holds, with `count` rooms it made and still holds
async function rooms(t, keepOpen, count, onerror) {
  const { me } = await openHandle(t, { opts: { keepOpen, onerror } })
  const made = []
  for (let i = 0; i < count; i++) made.push(await open(me.team, { name: `room ${i}` }))
  return { me, made }
}

test('past keepOpen, the room let go longest ago closes and the others stay open', async (t) => {
  const { made } = await rooms(t, 2, 4)
  const [first, second, third, fourth] = made
  await first.close()
  await second.close()
  t.absent(first.closing, 'two rooms nobody holds stay open')
  await second.close()
  t.absent(second.closing, 'a close nobody held it for changes nothing')
  await third.close()
  await waitUntil(() => first.closed)
  t.pass('the third one closed the least recently used')
  t.absent(second.closing, 'the second stays open')
  t.absent(third.closing, 'and the third')
  await fourth.close()
  await waitUntil(() => second.closed)
  t.pass('the fourth one closed the next')
  t.absent(third.closing)
  t.absent(fourth.closing)
})

test('an idle room opened again is the same room, and the most recently used', async (t) => {
  const { me, made } = await rooms(t, 2, 3)
  const [first, second, third] = made
  await first.close()
  await second.close()
  const again = await open(me.team, { id: first.id })
  t.is(again, first, 'a reopen gets the same room, never rebuilt')
  await again.close()
  await third.close()
  await waitUntil(() => second.closed)
  t.pass('the one let go before it closed')
  t.absent(first.closing, 'the reopened one stays open')
  t.absent(third.closing)
})

test('a room somebody holds is never closed by the count', async (t) => {
  const { me, made } = await rooms(t, 1, 3)
  const [held, second, third] = made
  const also = await open(me.team, { id: held.id })
  await also.close()
  await second.close()
  await third.close()
  await waitUntil(() => second.closed)
  t.pass('the idle one made room')
  t.absent(held.closing, 'the held one stays, however long ago it was opened')
  t.ok(await invite(held, {}), 'and it works')
})

test('a watch on a room ends with its last holder, and the room stays open for the next one', async (t) => {
  const { me, made } = await rooms(t, 2, 1)
  const [room] = made
  const also = await open(me.team, { id: room.id })
  const first = watch(room.messages)
  await also.close()
  t.absent(first.destroying, 'another holder keeps the room, with its watches')
  await room.close()
  await waitUntil(() => first.destroyed)
  t.absent(room.closing, 'the room stays open')
  t.is(room._owned.size, 0, 'with no watch left on it')
  await open(me.team, { id: room.id })
  const next = watch(room.messages)
  const { data } = await new Promise((resolve) => next.once('data', resolve))
  t.alike(data, [], 'and a watch after the reopen reads')
})

test("a watch a 'handle' listener starts as it runs follows the room through its holders' last close", async (t) => {
  const { me } = await rooms(t, 2, 0)
  let kept = null
  me.on('handle', (room) => (kept = watch(room.messages)))
  const room = await open(me.team, { name: 'clinic' })
  const held = watch(room.messages)
  await room.close()
  await waitUntil(() => held.destroyed)
  t.absent(kept.destroying, "the listener's watch is no holder's")
  const again = await open(me.team, { id: room.id })
  t.is(again, room, 'the same room, opened from idle: no second event')
  const seen = new Promise((resolve) => kept.on('data', ({ data }) => data.length && resolve(data)))
  await put(room.messages, { text: 'after' })
  t.is((await seen)[0].text, 'after', 'and it still reads')
  await room._end()
  await waitUntil(() => kept.destroyed)
  t.pass('it ends with the room')
})

test('the close that pushes a room out does not wait for it, and its failure reaches onerror', async (t) => {
  const errors = []
  const { made } = await rooms(t, 1, 2, (err) => errors.push(err))
  const [oldest, next] = made
  let closed = false
  const close = oldest.store.close.bind(oldest.store)
  oldest.store.close = async () => {
    await close()
    closed = true
    throw new Error('disk full')
  }
  await oldest.close()
  await next.close()
  t.absent(closed, 'it resolved while the room it pushed out still closes')
  await waitUntil(() => errors.length)
  t.alike(
    errors.map((err) => err.message),
    ['disk full'],
    'the failure of that close reached onerror'
  )
  t.absent(next.closing, 'and the room that pushed it out stays open')
})

test('a room opened again while the count still closes it opens anew, and works', async (t) => {
  const { me, made } = await rooms(t, 1, 2)
  const [first, second] = made
  await put(first.messages, { text: 'kept' })
  await first.close()
  await second.close()
  t.ok(first.closing && !first.closed, 'pushed out, still closing')
  const again = await open(me.team, { id: first.id })
  t.not(again, first, 'opened anew')
  await waitUntil(() => first.closed)
  await put(again.messages, { text: 'after' })
  const { data } = await get(again.messages)
  t.alike(data.map((m) => m.text).sort(), ['after', 'kept'], 'it reads and writes')
  t.ok(await invite(again, {}), 'and makes a code')
})

test('a room opened again while its close waits on a call opens anew, and works', async (t) => {
  const { me, made } = await rooms(t, 1, 1)
  const [first] = made
  await put(first.messages, { text: 'kept' })
  let release = null
  const held = new Promise((resolve) => {
    release = resolve
  })
  me._calls = { hangup: () => held }
  const ending = first._end()
  const opening = open(me.team, { id: first.id })
  me._calls = null
  release()
  const again = await opening
  t.not(again, first, 'opened anew')
  await ending
  await put(again.messages, { text: 'after' })
  const { data } = await get(again.messages)
  t.alike(data.map((m) => m.text).sort(), ['after', 'kept'], 'it reads and writes')
})

test('keepOpen 0 closes with the last holder at once', async (t) => {
  const { made } = await rooms(t, 0, 2)
  const [room, broken] = made
  await room.close()
  t.ok(room.closed)
  // its own close, so its failure is the caller's
  const close = broken.store.close.bind(broken.store)
  broken.store.close = async () => {
    await close()
    throw new Error('disk full')
  }
  const err = await broken.close().catch((e) => e)
  t.is(err?.message, 'disk full')
})

// an owner with a room and its code, and a second device to join it (keepOpen 0: a let-go room closes at once)
async function joining(t) {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  await a.me.store.bootstrap({ name: 'owner-root' })
  const room = await open(a.me.team, { name: 'clinic' })
  const code = await invite(room, { reuse: true })
  const b = await openHandle(t, { testnet, opts: { keepOpen: 0 } })
  return { b, code }
}

test('two joins of one code at once each hold the room: one closing leaves it to the other', async (t) => {
  const { b, code } = await joining(t)
  const [first, second] = await Promise.all([
    open(b.me.team, { invite: code }),
    open(b.me.team, { invite: code })
  ])
  t.is(first, second, 'the same room')
  await first.close()
  t.absent(second.closing, 'still open for the other')
  t.ok(await invite(second, {}), 'and it works')
  await second.close()
  t.ok(second.closed, 'the last close closes it')
})

test('joining a room this device already holds adds a hold', async (t) => {
  const { b, code } = await joining(t)
  const first = await open(b.me.team, { invite: code })
  const again = await open(b.me.team, { invite: code })
  t.is(again, first)
  await again.close()
  t.absent(first.closing, 'the first join still holds it')
  await first.close()
  t.ok(first.closed)
})

test('closing the device closes its idle rooms with it', async (t) => {
  const { me, made } = await rooms(t, 2, 3)
  const [held, first, second] = made
  await first.close()
  await second.close()
  t.absent(first.closing, 'idle')
  t.absent(second.closing, 'idle')
  await me.close()
  t.ok(first.closed, 'the idle rooms closed with the device')
  t.ok(second.closed)
  t.ok(held.closed, 'and the held one')
})

test('a close step that runs past its limit is named to onerror, and the close waits for it', async (t) => {
  const errors = []
  const { me, made } = await rooms(t, 2, 1, (err) => errors.push(err))
  const limit = durations.close
  durations.close = 20
  t.teardown(() => {
    durations.close = limit
  })

  let release = null
  const held = new Promise((resolve) => {
    release = resolve
  })
  const close = me.network.close.bind(me.network)
  me.network.close = () => held.then(close)

  const closing = me.close()
  const late = () => errors.find((err) => err.message.includes('the network'))
  await waitUntil(late)
  t.is(late().code, 'TIMEOUT')
  t.ok(made[0].closed, 'the steps before it ran')
  t.absent(me.closed, 'the close still waits for the step')

  release()
  await closing
  t.ok(me.closed)
  t.is(errors.filter((err) => err.message.includes('the network')).length, 1, 'named once')
})

// a home device and a staff device that share a lobby, which carries the connection; the staff device joined
// `count` rooms of the home's and let them go (keepOpen 0 unless `opts` says: a let-go room closes at once)
async function homes(t, count, opts = {}) {
  const testnet = await makeTestnet(t)
  const errors = []
  const device = async (more) => {
    const onerror = (err) => errors.push(err)
    return (await ceroOpen(t, { testnet, keepOpen: 0, onerror, ...more })).me
  }
  const home = await device()
  const staff = await device(opts)
  await open(staff.team, await invite(await open(home.team, { name: 'lobby' })))
  const units = []
  for (let i = 0; i < count; i++) {
    const unit = await open(home.team, { name: `unit ${i}` })
    const joined = await open(staff.team, await invite(unit))
    await waitUntil(async () => (await get(joined.status)).data.writable)
    await joined.close()
    units.push(unit)
  }
  return { home, staff, units, errors }
}

// each room the staff device opens, and how many are open at once
function opens(staff) {
  const seen = { ids: [], open: 0, most: 0, now: new Set() }
  staff.on('handle', (room) => {
    seen.ids.push(room.id)
    seen.now.add(room.id)
    seen.most = Math.max(seen.most, ++seen.open)
    room.once('close', () => {
      seen.open--
      seen.now.delete(room.id)
    })
  })
  return seen
}

// the queue keys a room by its id
const keyOf = (room) => room.id

test('rooms closed here that a member writes in open four at a time, and close again', async (t) => {
  const { staff, units } = await homes(t, 8)
  const seen = opens(staff)
  // each room is held once applied, until every room is open or waits its turn
  let release = null
  const gate = new Promise((resolve) => (release = resolve))
  staff._readers.push(() => gate)
  await Promise.all(units.map((unit) => put(unit.messages, { text: 'leak' })))
  // a room writes more than once: open or waiting, each counts once
  const held = (u) => seen.now.has(u.id) || staff._opens.has(keyOf(u))
  await waitUntil(() => units.every(held))
  release()
  await waitUntil(() => units.every((u) => seen.ids.includes(u.id)) && seen.open === 0)
  t.is(seen.most, 4, 'never more than four open for it')
})

test('a room the app holds is left alone when a member writes in it', async (t) => {
  const { staff, units } = await homes(t, 1)
  const [unit] = units
  const held = await open(staff.team, { id: unit.id })
  let loads = 0
  const load = staff._load.bind(staff)
  staff._load = (type, id) => (loads++, load(type, id))
  await put(unit.messages, { text: 'leak' })
  await waitUntil(async () => (await get(held.messages)).data.length === 1)
  // the write's signal came before its block: once it is read, nothing waits
  await waitUntil(() => staff._opens.size === 0)
  t.is(loads, 0, 'nothing took a hold on it')
  t.absent(held.closing, 'it stays open for the app')
})

test('a room the app opens while it is open for its news stays open for the app', async (t) => {
  const { staff, units } = await homes(t, 1)
  const [unit] = units
  let mine = null
  staff.once('handle', (room) => {
    mine = open(staff.team, { id: room.id })
  })
  await put(unit.messages, { text: 'leak' })
  await waitUntil(() => mine !== null)
  const room = await mine
  await waitUntil(() => staff._opens.size === 0)
  t.absent(room.closing, 'still open')
  t.is((await get(room.messages)).data.length, 1, 'and it reads')
  await room.close()
  t.ok(room.closed, "the app's close closes it")
})

test('a room opened for its news is closed again, never kept idle in place of one the app let go', async (t) => {
  const { staff, units } = await homes(t, 2, { keepOpen: 1 })
  const [unit, kept] = units
  const idle = () => [...staff.children].find((room) => room.id === kept.id)
  t.ok(idle(), 'the room the app let go last is kept idle')
  const seen = opens(staff)
  await put(unit.messages, { text: 'leak' })
  await waitUntil(() => seen.ids.includes(unit.id) && seen.open === 0)
  t.ok(idle(), 'and still is')
})

test('the device closing while a room is opened for its news leaves nothing open and reports nothing', async (t) => {
  const { staff, units, errors } = await homes(t, 1)
  const [unit] = units
  const load = staff._load.bind(staff)
  let closing = null
  staff._load = (type, id) => {
    const loading = load(type, id)
    closing ??= staff.close()
    return loading
  }
  await put(unit.messages, { text: 'leak' })
  await waitUntil(() => closing !== null)
  await closing
  t.is(staff.children.size + staff._pending.size + staff._ending.size, 0, 'no room open')
  t.is(staff.network.store.cores.size, 0, 'no core open')
  t.alike(errors, [], 'nothing reached onerror')
})

test('a room with news is not opened while the device sleeps, and is once it resumes', async (t) => {
  const { staff, units } = await homes(t, 1)
  const [unit] = units
  const writer = staff.network.store.get({ key: unit.store.writerKey })
  await writer.ready()
  await suspend(staff)
  await put(unit.messages, { text: 'leak' })
  // its block lands as a connection still carrying the room would bring it
  for (const session of writer.core.allSessions()) session.emit('append')
  await waitUntil(() => staff._opens.has(keyOf(unit)), 1000)
  t.pass('it waits, unopened, while the device sleeps')
  const seen = opens(staff)
  await resume(staff)
  await writer.close()
  await waitUntil(() => seen.ids.includes(unit.id) && seen.open === 0)
  t.pass('it opened once the device resumed, and closed again')
})

test('a failure while a room is open for its news reaches onerror, and the room closes', async (t) => {
  const { staff, units, errors } = await homes(t, 1)
  const [unit] = units
  staff._readers.push(async () => {
    throw new Error('read failed')
  })
  const seen = opens(staff)
  await put(unit.messages, { text: 'leak' })
  await waitUntil(() => errors.length && seen.open === 0)
  t.is(errors[0].message, 'read failed')
  t.alike(seen.ids, [unit.id], 'opened once, and closed')
})

test('writes landing as a room applies its news are applied in the same open', async (t) => {
  const { staff, units } = await homes(t, 1)
  const [unit] = units
  const seen = opens(staff)
  await Promise.all(['one', 'two', 'three'].map((text) => put(unit.messages, { text })))
  await waitUntil(() => seen.ids.length && seen.open === 0 && staff._opens.size === 0)
  t.alike(seen.ids, [unit.id], 'opened once')
})

test('a write landing once a room applied its news opens it once more', async (t) => {
  const { staff, units } = await homes(t, 1)
  const [unit] = units
  const seen = opens(staff)
  let release = null
  const gate = new Promise((resolve) => (release = resolve))
  staff._readers.push(() => gate)
  await put(unit.messages, { text: 'leak' })
  await waitUntil(() => seen.open === 1)
  for (const text of ['still', 'leaking']) await put(unit.messages, { text })
  const writer = discoveryKey(unit.store.writerKey)
  const opts = { auth: false, head: true, hints: false }
  await waitUntil(async () => {
    const [info] = await staff.network.store.storage.getInfos([writer], opts)
    return (info?.head?.length ?? 0) >= unit.store.length
  })
  release()
  await waitUntil(() => seen.ids.length === 2 && seen.open === 0)
  t.alike(seen.ids, [unit.id, unit.id], 'opened again for what landed as it was read')
})

test('a room no peer serves the blocks of closes again', async (t) => {
  const { home, staff, units, errors } = await homes(t, 1)
  const [unit] = units
  const seen = opens(staff)
  let read = 0
  staff._readers.push(async () => read++)
  // a core of another device's that names the room and that the room never applies, as a stranger's
  const stranger = home.network.store.get({ name: 'stranger' })
  await stranger.ready()
  const here = staff.network.store.get({
    key: stranger.key,
    userData: { referrer: unit.store.key }
  })
  await here.ready()
  t.teardown(() => Promise.all([stranger.close(), here.close()]))
  await stranger.append(b4a.from('knock'))
  await waitUntil(() => seen.ids.includes(unit.id) && seen.open === 0)
  t.is(read, 0, 'nothing read onto its row')
  t.alike(errors, [], 'and nothing reported')
})

test('a room this device left is not opened when a member writes in it', async (t) => {
  const { staff, units, errors } = await homes(t, 1)
  const [unit] = units
  const left = await open(staff.team, { id: unit.id })
  await leave(left)
  await waitUntil(async () => !(await get(staff.team, unit.id)).data)
  const seen = opens(staff)
  await put(unit.messages, { text: 'leak' })
  const writer = discoveryKey(unit.store.writerKey)
  const opts = { auth: false, head: true, hints: false }
  await waitUntil(async () => {
    const [info] = await staff.network.store.storage.getInfos([writer], opts)
    return (info?.head?.length ?? 0) >= unit.store.length
  })
  await waitUntil(() => staff._opens.size === 0)
  t.alike(seen.ids, [], 'nothing opened')
  t.alike(errors, [], 'nothing reported')
})

test('a write heard as the device closes opens nothing and reports nothing', async (t) => {
  const { staff, units, errors } = await homes(t, 1)
  const [unit] = units
  const writer = staff.network.store.get({ key: unit.store.writerKey })
  await writer.ready()
  let loads = 0
  const load = staff._load.bind(staff)
  staff._load = (type, id) => (loads++, load(type, id))
  const closing = staff.close()
  for (const session of writer.core.allSessions()) session.emit('append')
  await closing
  t.is(loads, 0, 'nothing opened')
  t.alike(errors, [], 'nothing reported')
})

test('a room a pass is telling is read once the pass is done', async (t) => {
  const { staff, units } = await homes(t, 1)
  const [unit] = units
  let release = null
  staff._tellings.set(unit.id, new Promise((resolve) => (release = resolve)))
  const seen = opens(staff)
  await put(unit.messages, { text: 'leak' })
  const writer = discoveryKey(unit.store.writerKey)
  const opts = { auth: false, head: true, hints: false }
  await waitUntil(async () => {
    const [info] = await staff.network.store.storage.getInfos([writer], opts)
    return (info?.head?.length ?? 0) >= unit.store.length && staff._opens.size > 0
  })
  t.alike(seen.ids, [], 'not while the pass tells it')
  staff._tellings.delete(unit.id)
  release()
  await waitUntil(() => seen.ids.includes(unit.id) && seen.open === 0)
  t.pass('read once the pass is done')
})

// a root of its own, over a store that hears a writer of a room, whose database is `db`
async function signalled(t, db) {
  const a = new Corestore(await t.tmp())
  const b = new Corestore(await t.tmp())
  const queue = turns(4)
  // the two writers' appends land as the room waits its turn, so one read walks both
  queue.pause()
  const errors = []
  const child = { _refs: 1, store: db, _end: async () => {}, close: async () => {} }
  const root = {
    store: {
      store: b,
      get: async () => ({ data: { type: 'team', encryptionKey: b4a.alloc(32), state: 'in' } })
    },
    _opens: queue,
    closing: false,
    _loading: new Map(),
    _tellings: new Map(),
    children: new Set(),
    _load: async () => child,
    _readers: [],
    _onerror: (err) => errors.push(err)
  }
  const stop = follow(root)
  const writers = []
  for (const name of ['w1', 'w2']) {
    const w = a.get({ name })
    await w.ready()
    await w.append(b4a.from(name))
    const here = b.get({ key: w.key, userData: { referrer: b4a.alloc(32, 7) } })
    await here.ready()
    writers.push(here)
  }
  const s1 = a.replicate(true)
  const s2 = b.replicate(false)
  s1.pipe(s2).pipe(s1)
  t.teardown(async () => {
    stop()
    s1.destroy()
    s2.destroy()
    await Promise.all([a.close(), b.close()])
  })
  await waitUntil(() => writers.every((w) => w.length === 1))
  // the follower reads each writer's referrer before it hears it: once these reads come back, so have its
  for (const w of writers) await w.getUserData('referrer')
  return { queue, errors }
}

test('a room whose database closes between two reads of what it applied throws nowhere', async (t) => {
  const db = new ReadyResource()
  let gets = 0
  db.bee = {
    system: {
      get: async () => {
        if (gets++ === 0) {
          db.closing = true
          db.bee = null
        }
        return { length: 100 }
      }
    }
  }
  const { queue, errors } = await signalled(t, db)
  queue.resume()
  await waitUntil(() => gets >= 1 && queue.size === 0)
  t.is(gets, 1, 'the walk stopped at the closed database')
  t.alike(errors, [])
})

test('a room that closes as its view is read arms nothing after', async (t) => {
  const db = new ReadyResource()
  let gets = 0
  let release = null
  const read = new Promise((resolve) => (release = resolve))
  db.bee = {
    system: {
      get: async () => {
        gets++
        await read
        return { length: 0 }
      }
    }
  }
  const { queue } = await signalled(t, db)
  queue.resume()
  await waitUntil(() => gets === 1)
  const armed = []
  const set = globalThis.setTimeout
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (ms === SERVED) armed.push(ms)
    return set(fn, ms, ...args)
  }
  t.teardown(() => (globalThis.setTimeout = set))
  db.emit('close')
  release()
  await waitUntil(() => queue.size === 0)
  t.alike(armed, [], 'no timer armed once it ended')
  const left = ['update', 'apply', 'close'].map((name) => db.listenerCount(name))
  t.alike(left, [0, 0, 0], 'and no listener left')
})
