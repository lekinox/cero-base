import test from 'brittle'
import process from 'process'
import { rmSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { Duplex } from 'streamx'
import hid from 'hypercore-id-encoding'
import b4a from 'b4a'

import { STATUS, cero, t } from '../../src/index.js'
import { build } from '../../src/build/index.js'
import { calls } from '../../src/extensions/index.js'
import { Context } from '../../src/contexts/context.js'
import { Line } from '../../src/calls/line.js'
import { CALL_DURATIONS } from '../../src/lib/constants.js'
import { serve } from '../../src/rpc/server.js'
import * as ui from '../../src/rpc/client.js'
import { makeTestnet, waitFor } from '../utils.js'
import { webrtc } from '../fixtures/webrtc.js'

test.configure({ timeout: 90000 })

const waitUntil = (fn, timeout = 30000) => waitFor(fn, { timeout })

// the verbs for what is held: the worker's for a context or a line of its own, the UI's for the rest
const on = (target) => {
  const held = target.ctx ?? target
  return held instanceof Context || held instanceof Line ? cero : ui
}
// the UI's client behind what it holds, to ask the worker what the verbs never would
const clientOf = (held) => held[Object.getOwnPropertySymbols(held)[0]]

const here = dirname(fileURLToPath(import.meta.url))
const buildRoot = join(here, '..', 'fixtures', '.build-calls')
process.on('exit', () => rmSync(buildRoot, { recursive: true, force: true }))

const app = { room: { messages: t.collection({ text: t.string }) } }
const extensions = [calls()]
// an app whose handle types have other names
const named = {
  ward: { notes: t.collection({ text: t.string }) },
  team: { notes: t.collection({ text: t.string }) }
}
const wardOnly = [calls({ types: ['ward'] })]

async function built(sub, list, defs = app) {
  const dir = join(buildRoot, sub)
  await build(dir, defs, { extensions: list })
  return (await import(pathToFileURL(join(dir, 'index.js')).href)).spec
}

const spec = await built('calls', extensions)
const plain = await built('plain', [])
const typed = await built('typed', extensions, named)
const limited = await built('limited', wardOnly, named)

async function device(t, testnet, { built: s = spec, list = extensions, ...opts } = {}) {
  const me = await cero(await t.tmp(), s, {
    bootstrap: testnet.bootstrap,
    extensions: list,
    ...opts
  })
  t.teardown(() => me.close().catch(() => {}), { order: 5 })
  return me
}

// a room the first device made and the others joined, each with it open and seated, each with
// the errors its onerror heard
async function ward(t, n = 2, { role = 'member', ...opts } = {}) {
  const testnet = await makeTestnet(t)
  const people = []
  for (let i = 0; i < n; i++) {
    const errors = []
    const me = await device(t, testnet, { ...opts, onerror: (err) => errors.push(err) })
    if (i === 0) {
      people.push({ me, room: await cero.open(me.room, { name: 'ward' }), errors })
      continue
    }
    const room = await cero.open(me.room, { invite: await cero.invite(people[0].room, { role }) })
    await waitUntil(() => room.database.writable || role === 'reader')
    await waitUntil(async () => (await cero.get(people[0].room.members, me.id)).data)
    people.push({ me, room, errors })
  }
  return { testnet, people }
}

function quiet(t, people) {
  t.alike(
    people.flatMap(({ errors }) => errors.map((err) => err.message)),
    [],
    'no device reported an error'
  )
}

async function peersOf(line, n) {
  return waitUntil(async () => {
    const { data } = await on(line).get(line.peers)
    return data.length === n && data
  })
}

async function connected(line) {
  return waitUntil(async () => {
    const { data } = await on(line).get(line.peers)
    return data.length && data.every((peer) => peer.status === STATUS.CONNECTED) && data
  })
}

async function going(room) {
  const { data } = await cero.get(room.calls)
  return data.filter((row) => !row.endedAt)
}

async function rung(me) {
  return (await on(me).get(me.local.rings)).data
}

async function ringing(me) {
  const [ring] = await waitUntil(async () => {
    const rows = await rung(me)
    return rows.length === 1 && rows
  })
  return ring
}

// every item of a watch, and whether it finished rather than broke
function follow(stream) {
  const seen = []
  const done = (async () => {
    for await (const item of stream) seen.push(item)
  })().then(
    () => true,
    () => false
  )
  return { seen, done }
}

function hex(key) {
  return b4a.toString(hid.decode(key), 'hex')
}

function shorten(t, values) {
  const was = { ...CALL_DURATIONS }
  Object.assign(CALL_DURATIONS, values)
  t.teardown(() => Object.assign(CALL_DURATIONS, was))
}

// a room's writes, counted as they are made
function count(room) {
  const ops = []
  const { call } = room.database
  room.database.call = function (op, data) {
    ops.push(op)
    return call.call(this, op, data)
  }
  return ops
}

// the two ends of an IPC pipe; `closes` carries a close across, as a pipe between processes does
function pair(closes = false) {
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
  if (closes) {
    a.once('close', () => b.destroy())
    b.once('close', () => a.destroy())
  }
  return [a, b]
}

async function served(t, testnet, built = spec, closes = false) {
  const [a, b] = pair(closes)
  const server = await serve(a, built, {
    storage: await t.tmp(),
    bootstrap: testnet.bootstrap,
    extensions: built === spec ? extensions : []
  })
  const client = await ui.cero(b, built)
  t.teardown(
    async () => {
      await ui.close(client).catch(() => {})
      await server.close().catch(() => {})
    },
    { order: 5 }
  )
  return { server, client }
}

test('calls: the rows are written only through the calls actions', async (t) => {
  const { people } = await ward(t, 1)
  const [{ room }] = people
  await cero.calls.dial(room)
  const [call] = await going(room)
  const {
    data: [row]
  } = await cero.get(room.participants)

  for (const write of [
    () => cero.put(room.calls, { createdBy: 'someone', status: STATUS.RINGING }),
    () => cero.set(room.calls, { id: call.id, endedAt: 1 }),
    () => cero.del(room.calls, call.id),
    () => cero.put(room.participants, { callId: call.id, memberId: 'someone' }),
    () => cero.set(room.participants, { id: row.id, audio: false }),
    () => cero.del(room.participants, row.id)
  ]) {
    await t.exception(write, /REFUSED/)
  }
  t.is((await going(room)).length, 1, 'the call stands')
  t.alike((await cero.get(room.participants, row.id)).data, row, 'and its row')
})

test('line: reading local controls and call state looks up only this device', async (t) => {
  const { people } = await ward(t, 1)
  const [{ room }] = people
  const line = await cero.calls.dial(room)
  await line._updating
  const db = room.database
  const { get } = db
  const reads = []
  db.get = function (name, query) {
    if (name === 'participants') reads.push(query)
    return get.call(this, name, query)
  }
  try {
    t.is((await cero.get(line.audio)).data, true)
    t.is((await cero.get(line.screen)).data, false)
    t.ok((await cero.get(line.call)).data.id)
    t.alike(reads, [line._device, line._device, line._device])
  } finally {
    db.get = get
  }
})

test('calls: an action that breaks a rule is refused, one a race made moot is not', async (t) => {
  const { people } = await ward(t, 1)
  const [{ me, room, errors }] = people
  await t.exception(() => cero.call(room.callStart, { to: 'everyone' }), /REFUSED/, 'to is ids')
  await t.exception(
    () => cero.call(room.callJoin, { call: 'gone' }),
    /REFUSED: INVALID: the call ended/,
    'a join names a call going'
  )
  await cero.call(room.callEnd, { call: 'gone' })
  await cero.call(room.callDeny, { call: 'gone', reason: '' })
  await cero.call(room.callLeave)
  await cero.call(room.callBeat)
  await cero.call(room.callLane, { lane: 'audio', on: false })
  t.alike((await cero.get(room.participants)).data, [], 'off a call, a device changes no row')
  t.alike(errors, [])
  await t.exception(() => cero.calls.dial(me), /INVALID/, 'a call is in a handle')
  await t.exception(() => cero.calls.dial(room, 'b'), /INVALID/)

  const line = await cero.calls.dial(room)
  const [call] = await going(room)
  await t.exception(
    () => cero.call(room.callLane, { lane: 'member', on: false }),
    /REFUSED/,
    'a lane is audio, video or screen, no other field of the row'
  )
  t.is((await cero.get(room.participants, line._device)).data.memberId, me.id)
  await cero.call(room.callJoin, { call: call.id, off: ['audio'] })
  t.is(
    (await cero.get(room.participants, line._device)).data.audio,
    false,
    'a join whose stream has a lane off turns it off on the seat it holds'
  )
  await t.exception(
    () => cero.call(room.callJoin, { call: call.id, off: ['screen'] }),
    /REFUSED: INVALID: off takes/,
    'off names audio or video'
  )
  await cero.call(room.callStart, { over: call.id })
  t.alike(
    (await going(room)).map((row) => row.id),
    [call.id],
    'a start over a call that is going joins it: one ends over only once every device on it is silent for the ghost time'
  )
  await t.exception(() => cero.calls.mute(line.screen), /INVALID/)
  await t.exception(() => cero.calls.mute(room.messages), /INVALID/)
  await t.exception(() => cero.calls.end(room), /INVALID/)
  await t.exception(() => cero.calls.dial(room, { to: 'b' }), /INVALID/)
  await t.exception(() => cero.calls.dial(room, { to: ['nobody'] }), /UNKNOWN/)
})

test('dial: two devices on a room see each other on line.peers', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room)
  const two = await cero.calls.dial(b.room)

  await peersOf(one, 1)
  const [seen] = await connected(one)
  t.alike(
    seen,
    {
      id: two._device,
      memberId: b.me.id,
      stream: null,
      screen: null,
      audio: true,
      video: true,
      status: STATUS.CONNECTED,
      sharing: false,
      level: 0
    },
    'with no WebRTC here, connected once the link to it is up, and no media'
  )
  t.is((await connected(two))[0].id, one._device, 'and the other way')
  const [call] = await going(a.room)
  t.is(call.createdBy, a.me.id, 'started by the first')
  await waitUntil(async () => (await going(a.room))[0].status === STATUS.ANSWERED)
  t.pass('answered once another member joined')
  quiet(t, people)
})

test('dial: the same room gives the same line, two rooms two lines, a closed one goes', async (t) => {
  const { people } = await ward(t, 1)
  const [{ me, room }] = people
  const other = await cero.open(me.room, { name: 'lobby' })
  const [one, again] = await Promise.all([cero.calls.dial(room), cero.calls.dial(room)])
  t.is(one, again, 'one line for the room')
  t.is(await cero.calls.dial(room), one)
  const two = await cero.calls.dial(other)
  t.not(two, one, 'another for another room')
  t.not(two.id, one.id)
  t.is((await going(room)).length, 1)
  t.is((await going(other)).length, 1)
  await cero.calls.leave(one)
  await cero.calls.leave(two)
  await waitUntil(() => me.device.calls.lines.size === 0)
  t.pass('closed lines are let go')
})

test('join: one that names a start folded into another joins the call going, one that names a call that ended is refused', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room)
  const [first] = await waitUntil(async () => {
    const calls = await going(b.room)
    return calls.length === 1 && calls
  })
  // what a device saw start, and joined, before a start made at once took its place
  await cero.call(b.room.callJoin, { call: 'folded' })
  const device = hid.encode(b.room.database.writerKey)
  t.is((await cero.get(b.room.participants, device)).data.callId, first.id, 'on the call going')
  await peersOf(one, 1)

  // a decline of the ring that start gave turns the call going down
  await cero.call(b.room.callLeave)
  await cero.call(b.room.callDeny, { call: 'folded', reason: 'busy' })
  t.is((await cero.get(b.room.calls, first.id)).data.denied[b.me.id], 'busy', 'a decline too')

  await cero.calls.leave(one)
  const two = await cero.calls.dial(a.room)
  await waitUntil(async () => (await going(b.room))[0]?.id !== first.id && (await going(b.room))[0])
  await t.exception(
    () => cero.call(b.room.callJoin, { call: first.id }),
    /REFUSED: INVALID: the call ended/,
    'an answer to a call that ended joins no other'
  )
  await cero.calls.leave(two)
  quiet(t, people)
})

test('decline: a decline of a ring that folded into a call that never rang its member turns nothing down', async (t) => {
  const { people } = await ward(t, 3)
  const [a, b, c] = people
  const one = await cero.calls.dial(a.room, { to: [c.me.id] })
  const [call] = await waitUntil(async () => {
    const calls = await going(b.room)
    return calls.length === 1 && calls
  })
  await cero.call(b.room.callDeny, { call: 'folded', reason: 'busy' })
  t.alike((await cero.get(b.room.calls, call.id)).data.denied, {}, 'nothing is turned down')
  await t.exception(
    () => cero.call(b.room.callDeny, { call: call.id, reason: '' }),
    /REFUSED: INVALID: the call does not ring them/,
    'a decline of the call itself by a member it never rang is refused'
  )
  await cero.calls.leave(one)
  quiet(t, people)
})

test('dial: two devices that start at once end on one call', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  const [one, two] = await Promise.all([cero.calls.dial(a.room), cero.calls.dial(b.room)])
  await peersOf(one, 1)
  await peersOf(two, 1)
  for (const { room } of people) {
    await waitUntil(async () => (await going(room)).length === 1)
    const { data: rows } = await cero.get(room.participants)
    t.is(new Set(rows.map((r) => r.callId)).size, 1, 'both on the same call')
  }
  quiet(t, people)
})

test('close: one leaves and the others carry on; the last one out ends the call', async (t) => {
  const { people } = await ward(t, 3)
  const [a, b, c] = people
  const lines = []
  for (const { room } of people) lines.push(await cero.calls.dial(room))
  const [one, two, three] = lines
  await peersOf(one, 2)

  for await (const { data } of cero.watch(one.peers)) {
    t.is(data.length, 2, 'a new watch starts with everyone on the call')
    break
  }

  const watching = follow(cero.watch(two.peers))
  await cero.calls.leave(two)
  t.ok(two.signal.aborted, 'its line closed')
  t.ok(await watching.done, 'and its watch finished')
  t.ok(await follow(cero.watch(two.peers)).done, 'a watch of a closed line finishes at once')
  t.is((await peersOf(one, 1))[0].id, three._device, 'the others carry on')
  t.is((await peersOf(three, 1))[0].id, one._device)
  t.is((await going(a.room)).length, 1, 'the call goes on')

  await cero.calls.leave(three)
  await peersOf(one, 0)
  t.is((await going(a.room)).length, 1, 'alone, still on')
  await cero.calls.leave(one)
  const {
    data: [call]
  } = await cero.get(a.room.calls)
  t.ok(call.endedAt > 0, 'the last one out ended it')
  t.is(call.endedBy, a.me.id)
  t.is((await cero.get(a.room.participants)).data.length, 0)
  await waitUntil(
    async () => (await going(b.room)).length === 0 && (await going(c.room)).length === 0
  )
  t.pass('on every device')
  quiet(t, people)
})

test('close: six devices, two members on two each, each line lists the other five; one leaves and comes back, and the call ends with the last device', async (t) => {
  const { testnet, people } = await ward(t, 4)
  // a second device for each of the first two members
  for (const { me: owner, room: theirs } of people.slice(0, 2)) {
    const errors = []
    const phrase = await cero.reveal(owner)
    const me = await device(t, testnet, { phrase, onerror: (err) => errors.push(err) })
    await waitUntil(async () => (await cero.get(me.room, theirs.id)).data?.encryptionKey)
    const room = await cero.open(me.room, { id: theirs.id })
    await waitUntil(() => room.database.writable)
    people.push({ me, room, errors })
  }
  const lines = []
  for (const { room } of people) lines.push(await cero.calls.dial(room))
  const all = async (n) => {
    for (const [i, line] of lines.entries()) {
      if (line.closed) continue
      await peersOf(line, n)
      const seen = await connected(line)
      const others = lines.filter((other, j) => j !== i && !other.closed)
      t.alike(
        seen.map((peer) => [peer.id, peer.memberId]).sort(),
        others.map((other) => [other._device, people[lines.indexOf(other)].me.id]).sort(),
        'the others, by device and member'
      )
    }
  }
  await all(5)
  t.pass('every line lists the other five, a member on two devices twice')

  await cero.calls.leave(lines[2])
  await all(4)
  t.pass('one leaves, the others list four')
  lines[2] = await cero.calls.dial(people[2].room)
  await all(5)
  t.pass('back, every line lists five again')

  const [a, , , , phone] = people
  const ids = (await going(a.room)).map((row) => row.id)
  // the second device of the first member is the last on the call
  for (const i of [3, 2, 1, 5, 0]) {
    await cero.calls.leave(lines[i])
    const open = lines.filter((line) => !line.closed)
    for (const line of open) await peersOf(line, open.length - 1)
    t.alike(
      (await going(phone.room)).map((row) => row.id),
      ids,
      'the call goes on'
    )
  }
  t.pass('one device of a member alone keeps it going')
  await cero.calls.leave(lines[4])
  const { data: call } = await cero.get(phone.room.calls, ids[0])
  t.ok(call.endedAt > 0, 'its last device leaving ends it')
  t.is(call.endedBy, a.me.id)
  for (const { room } of people) {
    await waitUntil(async () => (await going(room)).length === 0)
  }
  t.pass('on every device')
  quiet(t, people)
})

test('close: a line closed while it reads its rows arms no timer after it', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room)
  await cero.calls.dial(b.room)
  await peersOf(one, 1)
  t.teardown(() => clearTimeout(one._ghost))
  // the read of an update under way as the line closes, held until the close began
  const { _rows } = one
  let entered = null
  let release = null
  const inside = new Promise((resolve) => (entered = resolve))
  const held = new Promise((resolve) => (release = resolve))
  one._rows = async function () {
    entered()
    const rows = await _rows.call(this)
    await held
    return rows
  }
  one._update()
  await inside
  const closing = cero.calls.leave(one)
  const cleared = one._ghost
  release()
  await closing
  await one._updating
  t.ok(one._ghost === cleared, 'no ghost timer armed once the line closed')
})

test('close: a close followed at once by a dial leaves the device on the call', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room)
  const two = await cero.calls.dial(b.room)
  await peersOf(one, 1)
  await peersOf(two, 1)

  // a leave that takes its time: the dial after it waits for it
  const { call } = a.room.database
  a.room.database.call = async function (op, data) {
    if (op === 'callLeave') await new Promise((resolve) => setTimeout(resolve, 200))
    return call.call(this, op, data)
  }
  const leaving = cero.calls.leave(one)
  const again = await cero.calls.dial(a.room)
  await leaving
  t.not(again, one, 'a new line')
  t.absent(again.closed, 'that stays open')
  t.ok((await cero.get(a.room.participants, again._device)).data, 'its row is there')
  t.is((await peersOf(two, 1))[0].id, again._device, 'and the other sees it')
  quiet(t, people)
})

test('end: every line of the call closes and each watch finishes', async (t) => {
  const { people } = await ward(t, 3)
  const lines = []
  for (const { room } of people) lines.push(await cero.calls.dial(room))
  // every device sees every other: the end follows each start, and ends them all
  for (const line of lines) await peersOf(line, 2)
  const watches = lines.map((line) => follow(cero.watch(line.peers, { changes: true })))

  await cero.calls.end(lines[1])
  for (const [i, line] of lines.entries()) {
    await waitUntil(() => line.signal.aborted)
    t.ok(await watches[i].done, 'its line closed and its watch finished')
  }
  for (const { room } of people) {
    await waitUntil(async () => (await cero.get(room.participants)).data.length === 0)
    const {
      data: [call]
    } = await cero.get(room.calls)
    t.is(call.endedBy, people[1].me.id, 'ended by who ended it')
  }
  await t.exception(() => cero.calls.end(lines[0]), /CLOSED/, 'a closed line ends nothing')
  await t.exception(() => cero.calls.mute(lines[0].audio), /CLOSED/, 'and mutes nothing')
  quiet(t, people)
})

test('end: two ends at once report nothing', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room)
  const two = await cero.calls.dial(b.room)
  await peersOf(one, 1)
  await peersOf(two, 1)
  // apart, each ends the call it sees
  await a.me.device.network.suspend()
  await b.me.device.network.suspend()
  await cero.calls.end(one)
  await cero.calls.end(two)
  await a.me.device.network.resume()
  await b.me.device.network.resume()
  // a write after the end: seeing the other's, a device applied the other's end
  await cero.put(a.room.messages, { text: 'a' })
  await cero.put(b.room.messages, { text: 'b' })
  for (const { room } of people) {
    await waitUntil(async () => (await cero.get(room.messages)).data.length === 2)
  }
  quiet(t, people)
})

test('end: only a device on the call ends it', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room, { to: [b.me.id] })
  const [call] = await waitUntil(async () => {
    const rows = await going(b.room)
    return rows.length === 1 && rows
  })
  await t.exception(() => cero.call(b.room.callEnd, { call: call.id }), /REFUSED/)
  await cero.call(b.room.callLeave)
  t.is((await going(b.room)).length, 1, 'a leave from off the call changes nothing')
  t.absent(one.closed, 'a member it rings turns it down with decline')
})

test('end: an end ends the call its device is on, though its view named another', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  await a.me.device.network.suspend()
  await b.me.device.network.suspend()
  // each starts its own; the later start lands as a join of the first
  b.room.database.bee._now = () => Date.now() + 60000
  const one = await cero.calls.dial(a.room)
  const two = await cero.calls.dial(b.room)
  await cero.calls.end(two)
  await a.me.device.network.resume()
  await b.me.device.network.resume()
  await waitUntil(() => one.signal.aborted)
  for (const { room } of people) {
    await waitUntil(async () => (await going(room)).length === 0)
  }
  quiet(t, people)
})

test("dial: the caller's other device joining is no answer", async (t) => {
  const { testnet, people } = await ward(t)
  const [a, b] = people
  const phone = await device(t, testnet, { phrase: await cero.reveal(a.me) })
  await waitUntil(async () => (await cero.get(phone.room, a.room.id)).data?.encryptionKey)
  const mine = await cero.open(phone.room, { id: a.room.id })
  await waitUntil(() => mine.database.writable)

  const one = await cero.calls.dial(a.room)
  await cero.calls.dial(mine)
  await peersOf(one, 1)
  t.is((await going(a.room))[0].status, STATUS.RINGING, 'the caller on two devices')
  await cero.calls.dial(b.room)
  await waitUntil(async () => (await going(a.room))[0].status === STATUS.ANSWERED)
  t.pass('answered once another member joins')
})

test('decline: a decline in a group call stops only that member ringing', async (t) => {
  const { people } = await ward(t, 3)
  const [a, b, c] = people
  const one = await cero.calls.dial(a.room)
  const ring = await ringing(b.me)
  await ringing(c.me)
  await cero.calls.decline(b.room, ring, { reason: 'busy' })
  await waitUntil(async () => (await rung(b.me)).length === 0)
  t.is((await rung(c.me)).length, 1, 'the other member still rings')
  await waitUntil(async () => (await going(a.room))[0]?.denied?.[b.me.id] === 'busy')
  t.pass('the caller sees who turned it down, and why')
  t.absent(one.closed, 'the call goes on')
  const [call] = await going(a.room)
  await t.exception(
    () => cero.call(a.room.callDeny, { call: call.id, reason: '' }),
    /REFUSED/,
    'only a member it rings turns it down'
  )
  await cero.calls.dial(c.room, { to: [b.me.id] })
  await ringing(b.me)
  t.pass('named again, she rings again')
})

test('decline: a call someone answered goes on when every member it rang declines', async (t) => {
  const { people } = await ward(t, 3)
  const [a, b, c] = people
  const one = await cero.calls.dial(a.room, { to: [b.me.id] })
  await cero.calls.dial(c.room)
  await waitUntil(async () => (await going(b.room))[0]?.status === STATUS.ANSWERED)
  await cero.calls.decline(b.room, await ringing(b.me), { reason: 'busy' })
  await waitUntil(async () => (await going(a.room))[0]?.denied?.[b.me.id] === 'busy')
  t.absent(one.closed, 'answered, it goes on')
  quiet(t, people)
})

test('decline: the last decline of a call nobody answered ends it', async (t) => {
  const { people } = await ward(t, 3)
  const [a, b, c] = people
  // to every other member, the caller rung none
  const one = await cero.calls.dial(a.room)
  await cero.calls.decline(b.room, await ringing(b.me), { reason: 'busy' })
  t.absent(one.closed, 'one decline of two')
  await cero.calls.decline(c.room, await ringing(c.me), { reason: 'away' })
  await waitUntil(() => one.signal.aborted)
  const {
    data: [call]
  } = await cero.get(a.room.calls)
  t.alike(call.denied, { [b.me.id]: 'busy', [c.me.id]: 'away' })
  t.is(call.status, STATUS.MISSED)
  t.is(call.endedBy, c.me.id)
  quiet(t, people)
})

test('ghost: a silent device leaves line.peers on this clock, and a leave ends nothing for it', async (t) => {
  // no beat here: only the clock moves the watch
  shorten(t, { beat: 60000, ghost: 3000 })
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room)
  const two = await cero.calls.dial(b.room)
  await peersOf(one, 1)
  const ones = follow(cero.watch(one.peers))

  await cero.suspend(b.me)
  await waitUntil(() => ones.seen.at(-1)?.data.length === 0)
  t.pass('the silent one leaves the watch of line.peers on this clock')
  await cero.calls.leave(one)
  t.ok(await ones.done)
  t.is((await going(a.room)).length, 1, 'its row keeps the call: a leave never judges a clock')

  await cero.resume(b.me)
  await peersOf(two, 0)
  t.absent(two.closed, 'back, it is on the call still')
})

test('ghost: a dial onto a call with only ghosts on it ends that call and starts one', async (t) => {
  shorten(t, { beat: 300, ghost: 3000 })
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room)
  const {
    data: [row]
  } = await waitUntil(async () => {
    const res = await cero.get(b.room.participants)
    return res.data.length === 1 && res
  })
  const [first] = await going(b.room)
  await cero.suspend(a.me)
  await waitUntil(async () => {
    const { data } = await cero.get(b.room.participants, row.id)
    return Date.now() - data.seenAt > CALL_DURATIONS.ghost
  })

  const two = await cero.calls.dial(b.room)
  const [second] = await going(b.room)
  t.not(second.id, first.id, 'a new call')
  t.is(second.createdBy, b.me.id)
  const { data: old } = await cero.get(b.room.calls, first.id)
  t.ok(old.endedAt >= row.seenAt, 'the old one ended where its last device was heard')
  t.is(old.endedBy, null, 'by nobody')

  await cero.resume(a.me)
  await waitUntil(() => one.signal.aborted)
  t.pass("the ghost's line closes once it is back")
  t.absent(two.closed)
})

test('calls: a device with a clock 10 minutes fast joins and leaves a live call, and nothing ends', async (t) => {
  const { people } = await ward(t, 3)
  const [a, b, c] = people
  const one = await cero.calls.dial(a.room)
  const two = await cero.calls.dial(b.room)
  await peersOf(one, 1)

  c.room.database.bee._now = () => Date.now() + 10 * 60 * 1000
  const three = await cero.calls.dial(c.room)
  await peersOf(one, 2)
  await peersOf(two, 2)
  t.is((await going(a.room)).length, 1, 'it joined the call going')
  // later still: the rows of the others look older than the ghost time at its leave
  c.room.database.bee._now = () => Date.now() + 12 * 60 * 1000
  await cero.calls.leave(three)
  await peersOf(one, 1)
  await peersOf(two, 1)
  t.absent(one.closed)
  t.absent(two.closed)
  t.is((await going(a.room)).length, 1, 'the call goes on')
  quiet(t, people)
})

test('calls: an answer that lands after the caller left gets a refusal and rings nobody', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room, { to: [b.me.id] })
  await ringing(b.me)
  await a.me.device.network.suspend()
  await b.me.device.network.suspend()
  await cero.calls.leave(one)
  // it answers the call it sees, and its answer lands after the leave
  b.room.database.bee._now = () => Date.now() + 60000
  const two = await cero.calls.dial(b.room)
  await a.me.device.network.resume()
  await b.me.device.network.resume()
  await waitUntil(() => two.signal.aborted)
  t.ok(
    b.errors.some((err) => err.code === 'REFUSED' && /the call ended/.test(err.message)),
    'the answering device hears the refusal, and its line closes'
  )
  for (const { me, room } of people) {
    t.is((await going(room)).length, 0, 'no call started')
    t.alike(await rung(me), [], 'nobody rings')
  }
})

test('rings: a call rings only the members to names, on their devices', async (t) => {
  const { people } = await ward(t, 3)
  const [a, b, c] = people
  await cero.calls.dial(a.room, { to: [b.me.id] })
  const ring = await ringing(b.me)
  const [call] = await going(b.room)
  const { data: row } = await cero.get(b.me.room, b.room.id)
  t.alike(
    { id: ring.id, type: ring.type, name: ring.name, by: ring.rungBy, at: ring.rungAt },
    { id: b.room.id, type: 'room', name: row.name, by: a.me.id, at: call.createdAt }
  )
  t.ok(ring.expiresAt > Date.now() && ring.expiresAt <= Date.now() + CALL_DURATIONS.ring)
  await waitUntil(async () => (await going(c.room)).length === 1)
  t.alike(await rung(c.me), [], 'the other member is not rung')
  t.alike(await rung(a.me), [], 'nor the caller')
})

test('rings: a ring goes once another device of the member answers', async (t) => {
  const { testnet, people } = await ward(t)
  const [a, b] = people
  const phone = await device(t, testnet, { phrase: await cero.reveal(b.me) })
  await waitUntil(async () => (await cero.get(phone.room, b.room.id)).data?.encryptionKey)
  const mine = await cero.open(phone.room, { id: b.room.id })
  await waitUntil(() => mine.database.writable)

  await cero.calls.dial(a.room)
  await waitUntil(async () => (await rung(b.me)).length === 1 && (await rung(phone)).length === 1)
  t.pass('both devices of the member ring')
  const answered = await cero.calls.dial(mine)
  await waitUntil(async () => (await rung(b.me)).length === 0)
  t.alike(await rung(phone), [], 'answered on the phone, the ring goes on both')
  t.absent(answered.closed)
})

test('rings: a ring goes when the call ends, when its ringer leaves, and at its end', async (t) => {
  shorten(t, {})
  const { people } = await ward(t, 3)
  const [a, b, c] = people

  const one = await cero.calls.dial(a.room, { to: [b.me.id] })
  await ringing(b.me)
  await cero.calls.end(one)
  await waitUntil(async () => (await rung(b.me)).length === 0)
  t.pass('gone with the end')

  const two = await cero.calls.dial(a.room, { to: [b.me.id, c.me.id] })
  await ringing(b.me)
  const three = await cero.calls.dial(c.room)
  await peersOf(two, 1)
  await cero.calls.leave(two)
  await waitUntil(async () => (await rung(b.me)).length === 0)
  t.pass('gone once its ringer left, though the call goes on')
  await cero.calls.leave(three)
  await waitUntil(async () => (await going(a.room)).length === 0)

  CALL_DURATIONS.ring = 2000
  const four = await cero.calls.dial(a.room, { to: [b.me.id] })
  await ringing(b.me)
  await waitUntil(async () => (await rung(b.me)).length === 0)
  t.absent(four.closed, 'gone at its end, the call still on')
})

test('rings: a callee whose clock is a minute ahead still rings, for the ring time on its clock', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  b.me.device.calls.now = () => Date.now() + 60000
  await cero.calls.dial(a.room, { to: [b.me.id] })
  const ring = await ringing(b.me)
  t.ok(ring.expiresAt > Date.now() + 60000, 'it ends on its own clock')
})

test('rings: a device that first sees a ring older than the fresh time does not ring', async (t) => {
  shorten(t, { fresh: 1000 })
  const { people } = await ward(t, 2, { maxIdleOpen: 0 })
  const [a, b] = people
  await cero.close(b.room)
  const line = await cero.calls.dial(a.room, { to: [b.me.id] })
  const [call] = await going(a.room)
  await waitUntil(() => Date.now() > call.createdAt + CALL_DURATIONS.fresh)
  const written = []
  const { store } = b.me.local.rings
  const { put } = store
  store.put = function (name, row) {
    if (name === 'rings') written.push(row)
    return put.call(this, name, row)
  }
  const room = await cero.open(b.me.room, { id: a.room.id })
  await waitUntil(async () => (await cero.get(room.participants)).data.length === 1)
  await b.me.device.calls._rings
  t.alike(written, [], 'no ring for it, not even for a moment')
  t.absent(line.closed)
})

test('rings: a ring past its end is gone at the next start', async (t) => {
  const testnet = await makeTestnet(t)
  const dir = await t.tmp()
  const opts = { bootstrap: testnet.bootstrap, extensions }
  let me = await cero(dir, spec, opts)
  t.teardown(() => me.close().catch(() => {}), { order: 5 })
  await cero.put(me.local.rings, { id: 'over', type: 'room', expiresAt: Date.now() - 1 })
  await cero.put(me.local.rings, { id: 'ringing', type: 'room', expiresAt: Date.now() + 60000 })
  await me.close()
  me = await cero(dir, spec, opts)
  await waitUntil(async () => (await rung(me)).length === 1)
  t.is((await rung(me))[0].id, 'ringing')
})

test('rings: a dial with to onto a call going rings those members too', async (t) => {
  const { people } = await ward(t, 3)
  const [a, b, c] = people
  const line = await cero.calls.dial(a.room, { to: [b.me.id] })
  await ringing(b.me)
  await cero.calls.mute(line.audio)
  t.is(await cero.calls.dial(a.room, { to: [c.me.id] }), line, 'the line it is on')
  const ring = await ringing(c.me)
  t.is(ring.rungBy, a.me.id, 'rung by the one who named it')
  t.is((await cero.get(a.room.participants, line._device)).data.audio, false, 'its flags kept')
  await cero.calls.dial(b.room, { to: [c.me.id] })
  await waitUntil(async () => (await rung(c.me))[0]?.rungBy === b.me.id)
  t.pass('and by one who joins naming it')
  quiet(t, people)
})

test('mute: the flags reach the other device and show in changes', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room)
  const two = await cero.calls.dial(b.room)
  await peersOf(two, 1)
  const changed = []
  const watching = (async () => {
    for await (const { changes } of cero.watch(two.peers, { changes: true })) {
      changed.push(...changes)
    }
  })()

  await cero.calls.mute(one.audio)
  await waitUntil(() => changed.some(({ next }) => next?.audio === false))
  const muted = changed.find(({ next }) => next?.audio === false)
  t.is(muted.prev.audio, true, 'from on')
  t.is(muted.next.video, true, 'the other lane as it was')
  await cero.calls.mute(one.video)
  await cero.calls.mute(one.audio, false)
  await waitUntil(async () => {
    const { data } = await cero.get(two.peers)
    return data[0].audio === true && data[0].video === false
  })
  t.pass('every mute lands')
  await cero.calls.end(two)
  await watching
})

test('readers cannot dial, and a call does not ring them', async (t) => {
  const { people } = await ward(t, 2, { role: 'reader' })
  const [host, reader] = people
  await t.exception(() => cero.calls.dial(reader.room), /NOT_WRITABLE|REFUSED/)
  t.is((await going(reader.room)).length, 0)
  t.is(reader.me.device.calls.lines.size, 0, 'the failed dial left no line')
  await cero.calls.dial(host.room)
  await waitUntil(async () => (await going(reader.room)).length === 1)
  await reader.me.device.calls._rings
  t.alike(await rung(reader.me), [], 'a reader cannot answer, so nothing rings her')
})

test('close: an app closing leaves its calls first', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room)
  await cero.calls.dial(b.room)
  await peersOf(one, 1)
  const { database: store } = b.room
  const { waitHeld: held } = store
  let asked = false
  store.waitHeld = function () {
    asked = true
    return held.call(this)
  }
  await cero.close(b.me)
  t.ok(asked, 'it waits for a peer to hold its leave')
  await peersOf(one, 0)
  t.absent(one.closed, 'the other carries on')
  t.is((await going(a.room)).length, 1)
})

test('close: a member leaving the room leaves its call first', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room)
  const two = await cero.calls.dial(b.room)
  await peersOf(one, 1)
  await cero.leave(b.room)
  await waitUntil(() => two.signal.aborted)
  await peersOf(one, 0)
  t.absent(one.closed)
})

test('close: a member removed from the room is off the call at once', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room)
  const two = await cero.calls.dial(b.room)
  await peersOf(one, 1)
  await cero.del(a.room.members, b.me.id)
  t.alike((await cero.get(one.peers)).data, [], 'off line.peers as the removal resolves')
  await waitUntil(() => two.signal.aborted)
  t.pass('and her line closes')
  t.absent(one.closed)
})

test('close: a device removed from the room is off the call at once', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room)
  const two = await cero.calls.dial(b.room)
  await peersOf(one, 1)
  await cero.del(a.room.devices, two._device)
  t.alike((await cero.get(one.peers)).data, [], 'off line.peers as the removal resolves')
  t.absent(one.closed)
})

test('close: a member made a reader is off the call', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room)
  const two = await cero.calls.dial(b.room)
  await peersOf(one, 1)
  await cero.set(a.room.members, { id: b.me.id, role: 'reader' })
  t.alike((await cero.get(one.peers)).data, [], 'a reader holds no seat on a call')
  await waitUntil(() => two.signal.aborted)
  t.absent(one.closed)
})

test('close: a removal that leaves nobody on the call ends it', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  const two = await cero.calls.dial(b.room)
  await waitUntil(async () => (await going(a.room)).length === 1)
  await cero.del(a.room.members, b.me.id)
  t.is((await going(a.room)).length, 0, 'ended as the removal resolves')
  await waitUntil(() => two.signal.aborted)
})

test('close: a line stays through a seat that flaps', async (t) => {
  const { people } = await ward(t, 1)
  const [{ room }] = people
  const line = await cero.calls.dial(room)
  room.database.emit('unwritable')
  room.database.emit('writable')
  await cero.calls.mute(line.audio)
  t.absent(line.closed, 'only its row going closes it')
})

test('dial: a device back from a crash joins again on its row, beats a stale one, and leaves a call nobody else is heard on', async (t) => {
  shorten(t, {})
  const testnet = await makeTestnet(t)
  const dir = await t.tmp()
  const opts = { bootstrap: testnet.bootstrap, extensions }
  let a = await cero(dir, spec, opts)
  t.teardown(() => a.close().catch(() => {}), { order: 5 })
  const room = await cero.open(a.room, { name: 'ward' })
  const b = await device(t, testnet)
  const theirs = await cero.open(b.room, { invite: await cero.invite(room) })
  await waitUntil(() => theirs.database.writable)
  const c = await device(t, testnet)
  await cero.open(c.room, { invite: await cero.invite(room) })
  await waitUntil(async () => (await cero.get(room.members, c.id)).data)
  const one = await cero.calls.dial(room)
  const two = await cero.calls.dial(theirs)
  await peersOf(one, 1)
  await peersOf(two, 1)

  // the app dies with its line open: no leave reaches the log
  const crash = async () => {
    a.device.calls._hangup = async (id) => {
      await (await a.device.calls.lines.get(id))?._drop()
      return null
    }
    await a.close()
    a = await cero(dir, spec, opts)
    const back = await cero.open(a.room, { id: room.id })
    const ops = count(back)
    const { data: row } = await cero.get(back.participants, hid.encode(back.database.writerKey))
    return { back, ops, row }
  }

  let { back, ops, row } = await crash()
  let line = await cero.calls.dial(back)
  t.alike(ops, ['callJoin'], 'it joins again')
  t.is(line._key, row.key, 'on the key pair its row names')
  t.is((await peersOf(line, 1))[0].id, two._device, 'on the call it was on')

  ;({ back, ops } = await crash())
  line = await cero.calls.dial(back, { to: [c.id] })
  t.alike(ops, ['callJoin'], 'with to, it rings them')
  await ringing(c)

  ;({ back, ops } = await crash())
  // its row looks old on its clock: it beats at once, long before its next beat is due
  a.device.calls.now = () => Date.now() + 6 * 60 * 1000
  line = await cero.calls.dial(back)
  await waitUntil(() => ops.length > 1)
  a.device.calls.now = () => Date.now()
  t.alike(ops.slice(0, 2), ['callJoin', 'callBeat'], 'a stale row beats at once')

  const [first] = await going(back)
  await cero.calls.leave(two)
  await waitUntil(async () => (await cero.get(back.participants)).data.length === 1)
  ;({ back, ops } = await crash())
  line = await cero.calls.dial(back)
  t.alike(ops, ['callLeave', 'callStart'], 'alone on it, it leaves and starts anew')
  const [second] = await going(back)
  t.not(second.id, first.id)
  t.is((await cero.get(back.calls, first.id)).data.endedBy, a.id, 'its leave ended the old one')
  t.absent(line.closed)
})

test('lines: local.lines names the rooms this device holds a seat in, through a crash, and follows the call with the room closed', async (t) => {
  const testnet = await makeTestnet(t)
  const dir = await t.tmp()
  const errors = []
  const opts = { bootstrap: testnet.bootstrap, extensions, onerror: (err) => errors.push(err) }
  let a = await cero(dir, spec, opts)
  t.teardown(() => a.close().catch(() => {}), { order: 5 })
  const room = await cero.open(a.room, { name: 'ward' })
  const b = await device(t, testnet)
  const theirs = await cero.open(b.room, { invite: await cero.invite(room) })
  await waitUntil(() => theirs.database.writable)
  await waitUntil(async () => (await cero.get(room.members, b.id)).data)
  const listed = async () => {
    const { data } = await cero.get(a.local.lines)
    return data.map(({ id, type, name }) => ({ id, type, name }))
  }
  const count = (n) => waitUntil(async () => (await listed()).length === n)
  const here = [{ id: room.id, type: room.type, name: 'ward' }]
  // the app dies with its line open: no leave reaches the log
  const crash = async () => {
    a.device.calls._hangup = async (id) => {
      await (await a.device.calls.lines.get(id))?._drop()
      return null
    }
    await a.close()
    a = await cero(dir, spec, opts)
  }

  t.alike(await listed(), [], 'none off a call')
  const line = await cero.calls.dial(room)
  const two = await cero.calls.dial(theirs)
  await count(1)
  t.alike(await listed(), here, 'the room of its call')
  await cero.calls.leave(line)
  await count(0)
  t.pass('gone once it left')

  await cero.calls.dial(room)
  await count(1)
  await crash()
  t.alike(await listed(), here, 'still listed after a crash, with no room opened')
  let back = await cero.open(a.room, { id: room.id })
  await cero.calls.dial(back)
  t.alike(await listed(), here, 'and while it is back on the call')

  await crash()
  back = await cero.open(a.room, { id: room.id })
  await cero.call(back.callLeave)
  await count(0)
  t.pass('a leave of the seat it left unlists it')
  await peersOf(two, 0)

  await cero.calls.dial(back)
  await count(1)
  await crash()
  await cero.calls.end(two)
  await count(0)
  t.pass('a call that ended while it was away is unlisted, though the app opened no room')
  await waitUntil(() => a.device.calls._kept.size === 0)
  t.pass('and the room held open for it is let go')

  // a quit leaves its calls: unlisted with the leave, though the app closes before the row is followed
  await cero.calls.dial(await cero.open(a.room, { id: room.id }))
  await count(1)
  a.device.calls._mark = async () => {}
  await a.close()
  a = await cero(dir, spec, opts)
  t.alike(await listed(), [], 'a quit on a call leaves nothing listed')

  const service = a.device.calls
  await a.close()
  // a read under way as the app closes finds its store closed
  service._queue(() => Promise.reject(new Error('Hyperdb is closed')))
  await service._rings
  t.alike(
    errors.map((err) => err.message),
    [],
    'a step that runs as the app closes reports nothing'
  )
})

test('rings: a redial after a crash rings again', async (t) => {
  shorten(t, { ring: 1000 })
  const testnet = await makeTestnet(t)
  const dir = await t.tmp()
  const opts = { bootstrap: testnet.bootstrap, extensions }
  let a = await cero(dir, spec, opts)
  t.teardown(() => a.close().catch(() => {}), { order: 5 })
  const room = await cero.open(a.room, { name: 'ward' })
  const b = await device(t, testnet)
  const theirs = await cero.open(b.room, { invite: await cero.invite(room) })
  await waitUntil(() => theirs.database.writable)
  await waitUntil(async () => (await cero.get(room.members, b.id)).data)

  await cero.calls.dial(room, { to: [b.id] })
  const first = await ringing(b)
  await waitUntil(async () => (await rung(b)).length === 0)
  a.device.calls._hangup = async (id) => {
    await (await a.device.calls.lines.get(id))?._drop()
    return null
  }
  await a.close()
  a = await cero(dir, spec, opts)
  const back = await cero.open(a.room, { id: room.id })
  await cero.calls.dial(back, { to: [b.id] })
  const again = await ringing(b)
  t.ok(again.rungAt > first.rungAt, 'a new ring')
})

test('dial: a line holds its room open until it closes', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await device(t, testnet, { maxIdleOpen: 0 })
  const room = await cero.open(me.room, { name: 'ward' })
  const line = await cero.calls.dial(room)
  await cero.close(room)
  t.absent(room.closing, 'the call keeps it open')
  await cero.calls.leave(line)
  await waitUntil(() => room.closed)
  t.pass('and lets it go with its last close')
})

test('transport: a line holds a connection to each other device by the key in its row, and lets a ghost go', async (t) => {
  shorten(t, { beat: 60000, ghost: 3000 })
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room)
  const two = await cero.calls.dial(b.room)
  await connected(one)
  const { data: row } = await cero.get(a.room.participants, two._device)
  t.is(row.key, two._key, 'its row carries its call key')
  t.alike([...one._call.connections.keys()], [hex(row.key)], 'one connection, to that key')

  await cero.suspend(b.me)
  t.ok(two._call._peers.suspended, 'the transport suspends with the app')
  const [away] = await waitUntil(async () => {
    const { data } = await cero.get(one.peers)
    return data[0]?.status === STATUS.RECONNECTING && data
  })
  t.is(away.id, two._device, 'one in the background is on the call, not connected')
  await waitUntil(() => one._call._peers.keys.size === 0)
  t.pass('a ghost on this clock is let go')
  await cero.resume(b.me)
  await waitUntil(() => !two._call._peers.suspended)
  t.pass('and resumes with it')
  // past the ghost time both are silent to each other: a write of each row makes it heard again
  await cero.calls.mute(one.audio)
  await cero.calls.mute(two.audio)
  await connected(one)
  t.pass('heard again, it is connected again')
  quiet(t, people)
})

test('transport: a device on the call with no key in its row is shown, never connected', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  await cero.call(a.room.callStart, {})
  await waitUntil(async () => (await going(b.room)).length === 1)
  const line = await cero.calls.dial(b.room)
  const [seen] = await peersOf(line, 1)
  t.is(seen.memberId, a.me.id)
  t.is(seen.status, STATUS.CONNECTING, 'never reached: it is arriving')
  t.alike((await cero.get(line.peers, { status: 0 })).data, [seen])
  t.is((await cero.get(line.peers, { status: STATUS.CONNECTED })).size, 0)
  t.is(line._call._peers.keys.size, 0, 'nobody to hold')
  quiet(t, people)
})

test('transport: a device that left and comes back is arriving, not reconnecting', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  const one = await cero.calls.dial(a.room)
  const two = await cero.calls.dial(b.room)
  await connected(one)
  const { key } = (await cero.get(a.room.participants, two._device)).data
  await cero.calls.leave(two)
  await peersOf(one, 0)
  // back on the call by its row alone, with nothing listening on its key: it stays out of reach
  const [{ id: call }] = await going(b.room)
  await cero.call(b.room.callJoin, { call, key })
  const [seen] = await peersOf(one, 1)
  t.is(seen.status, STATUS.CONNECTING)
  quiet(t, people)
})

test('transport: a key two seats claim is held for neither, so no device shows under another', async (t) => {
  const { people } = await ward(t, 3)
  const [a, b, c] = people
  const one = await cero.calls.dial(a.room)
  const two = await cero.calls.dial(b.room)
  await connected(one)
  const { key } = (await cero.get(a.room.participants, two._device)).data

  // c takes a seat under b's key
  const [{ id: call }] = await going(c.room)
  await cero.call(c.room.callJoin, { call, key })
  const seen = await waitUntil(async () => {
    const { data } = await cero.get(one.peers)
    return data.length === 2 && data.every((peer) => peer.status !== STATUS.CONNECTED) && data
  })
  t.alike(seen.map((peer) => peer.memberId).sort(), [b.me.id, c.me.id].sort(), 'both are listed')
  t.is(one._call._peers.keys.size, 0, 'the key is held for neither')

  await cero.call(c.room.callLeave)
  const [back] = await connected(one)
  t.is(back.memberId, b.me.id, 'alone on its key again, b is reached')
  await connected(two)
  quiet(t, people)
})

test('transport: a seat whose key is no key is refused at apply', async (t) => {
  const { people } = await ward(t)
  const [a, b] = people
  await t.exception(() => cero.call(a.room.callStart, { key: 'nope' }), /REFUSED/, 'on a start')
  t.alike(await going(a.room), [], 'no call was started')
  const one = await cero.calls.dial(a.room)
  const [{ id: call }] = await waitUntil(async () => {
    const rows = await going(b.room)
    return rows.length === 1 && rows
  })
  await t.exception(() => cero.call(b.room.callJoin, { call, key: 'nope' }), /REFUSED/, 'on a join')
  t.is((await cero.get(b.room.participants)).data.length, 1, 'no seat was taken')
  // the others read the call as before
  const two = await cero.calls.dial(b.room)
  await peersOf(one, 1)
  await peersOf(two, 1)
  quiet(t, people)
})

test('transport: every dial of a room is on one key pair, which waits for the line before to let it go', async (t) => {
  const { people } = await ward(t, 1)
  const [{ me, room }] = people
  const first = await cero.calls.dial(room)
  t.is((await cero.get(room.participants, first._device)).data.key, first._key)

  // a close slow to let the key pair go, as offline: it finishes once the next dial waits for it
  const order = []
  let release = null
  const held = new Promise((resolve) => (release = resolve))
  const { close } = first._call
  first._call.close = function () {
    return held.then(() => close.call(this)).then(() => order.push('let go'))
  }
  const hangups = me.device.calls._hangups
  hangups.get = function (id) {
    release()
    return Map.prototype.get.call(this, id)
  }
  const closing = cero.calls.leave(first)
  const again = await cero.calls.dial(room)
  order.push('dialed')
  release()
  await closing
  t.alike(order, ['let go', 'dialed'], 'the next line waits for the one before to let it go')
  t.is(again._key, first._key, 'the same key pair')
  const lobby = await cero.open(me.room, { name: 'lobby' })
  t.not((await cero.calls.dial(lobby))._key, first._key, 'another room, another')
  quiet(t, people)
})

test('beat: one at a time, none while the app is suspended', async (t) => {
  shorten(t, { beat: 50 })
  const { people } = await ward(t, 1)
  const [{ me, room }] = people
  let inflight = 0
  let most = 0
  let beats = 0
  let open = null
  const held = new Promise((resolve) => (open = resolve))
  const { call } = room.database
  // the beats are counted, never written: a write would wait on the suspended storage
  room.database.call = async function (op, data) {
    if (op !== 'callBeat') return call.call(this, op, data)
    beats++
    most = Math.max(most, ++inflight)
    try {
      if (beats === 1) await held
    } finally {
      inflight--
    }
  }
  await cero.calls.dial(room)
  await waitUntil(() => beats === 1)
  // the app comes back with its row stale: still no second beat while one is in flight
  me.emit('status')
  const since = Date.now()
  await waitUntil(() => Date.now() - since > 10 * CALL_DURATIONS.beat)
  t.is(beats, 1, 'none while one is in flight')
  open()
  await waitUntil(() => beats >= 3)
  t.is(most, 1, 'never two at once')

  await cero.suspend(me)
  const before = beats
  const paused = Date.now()
  await waitUntil(() => Date.now() - paused > 10 * CALL_DURATIONS.beat)
  t.is(beats, before, 'none while suspended')
  await cero.resume(me)
  await waitUntil(() => beats > before)
})

test('beat: the app back from the background beats at once', async (t) => {
  const { people } = await ward(t, 1)
  const [{ me, room }] = people
  await cero.calls.dial(room)
  const ops = count(room)
  await cero.suspend(me)
  // long enough asleep for its row to be stale
  me.device.calls.now = () => Date.now() + 10 * 60 * 1000
  await cero.resume(me)
  await waitUntil(() => ops.includes('callBeat'))
  me.device.calls.now = () => Date.now()
  t.pass('it beat on resume, not at its next beat')
})

test('dial: refused without the calls() extension', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), plain, { bootstrap: testnet.bootstrap, extensions: [] })
  t.teardown(() => me.close().catch(() => {}), { order: 5 })
  const room = await cero.open(me.room, { name: 'ward' })
  await t.exception(() => cero.calls.dial(room), /INVALID: dial needs the calls extension/)
  await t.exception(() => cero.calls.dial(me), /INVALID/)
})

test('rpc: dial is refused without the calls() extension', async (t) => {
  const testnet = await makeTestnet(t)
  const { client } = await served(t, testnet, plain)
  const theirs = await ui.open(client.room, { name: 'ward' })
  const err = await ui.calls.dial(theirs).catch((err) => err)
  t.is(err.code, 'INVALID', 'the same over RPC')
})

test('calls: every handle type has them, or the types named', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await device(t, testnet, { built: typed })
  for (const type of ['ward', 'team']) {
    const handle = await cero.open(me[type], { name: type })
    const line = await cero.calls.dial(handle)
    t.is((await going(handle)).length, 1, `a call in a ${type}`)
    await cero.calls.leave(line)
  }

  const errors = []
  const onerror = (err) => errors.push(err)
  const only = await device(t, testnet, { built: limited, list: wardOnly, onerror })
  const wards = await cero.open(only.ward, { name: 'ward' })
  await cero.calls.dial(wards)
  t.absent(only.team.calls, 'the type not named has none')
  const team = await cero.open(only.team, { name: 'team' })
  await t.exception(() => cero.calls.dial(team), /INVALID/)
  await only.device.calls._rings
  t.alike(errors, [], 'and one of it is not followed for a call')

  await t.exception(
    () => built('unknown', [calls({ types: ['nope'] })], named),
    /INVALID: calls: no type nope/
  )
})

test('rpc: every verb runs in the worker as in process', async (t) => {
  const testnet = await makeTestnet(t)
  const { client, server } = await served(t, testnet)
  const b = await device(t, testnet)
  const room = await ui.open(client.room, { name: 'ward' })
  const theirs = await cero.open(b.room, { invite: await ui.invite(room) })
  await waitUntil(() => theirs.database.writable)
  await waitUntil(async () => (await ui.get(room.members, b.id)).data)

  const ringer = await cero.calls.dial(theirs, { to: [client.id] })
  const ring = await ringing(client)
  await t.exception(ui.decline(room, ring), /INVALID/)
  await t.exception(ui.calls.decline(room, { id: room.id, status: STATUS.ASKING }), /INVALID/)
  await t.exception(ui.calls.decline(room, ring, 'busy'), /INVALID/)
  await ui.calls.decline(room, ring, { reason: 'busy' })
  await waitUntil(() => ringer.signal.aborted)
  t.is((await cero.get(theirs.calls)).data[0].denied[client.id], 'busy', 'decline crosses')

  const camera = webrtc().camera()
  const line = await ui.calls.dial(room, { to: [b.id], stream: camera })
  t.is(await ui.calls.dial(room), line, 'the same line for the same room')
  t.absent(server.contexts.get(line.id)._media, 'no media goes to the worker')
  await ringing(b)
  const two = await cero.calls.dial(theirs)
  await peersOf(line, 1)
  const [seen] = await connected(line)
  t.alike(seen, {
    id: two._device,
    memberId: b.id,
    stream: null,
    screen: null,
    audio: true,
    video: true,
    status: STATUS.CONNECTED,
    sharing: false,
    level: 0
  })
  await ui.calls.share(line.screen, camera)
  t.is((await ui.get(line.screen)).data, false, 'a share where no WebRTC runs shows nothing shared')
  await ui.calls.share(line, null)
  t.alike((await ui.get(line.peers)).data, [seen], 'with no WebRTC in the UI, share does nothing')

  const changed = []
  const watching = (async () => {
    for await (const { changes } of ui.watch(line.peers, { changes: true })) {
      changed.push(...changes)
    }
  })()
  await cero.calls.mute(two.audio)
  await waitUntil(() => changed.some(({ next }) => next?.audio === false))
  await ui.calls.mute(line.video)
  await waitUntil(async () => (await cero.get(two.peers)).data[0]?.video === false)
  await ui.calls.mute(line.video, false)
  await waitUntil(async () => (await cero.get(two.peers)).data[0]?.video === true)
  t.pass('mute and unmute cross both ways')
  await t.exception(() => ui.calls.mute(line.screen), /INVALID/)

  const asked = (verb, ...args) => clientOf(line).verb(line, verb, args)
  await t.exception(() => asked('get', 'member', false), /UNKNOWN/, 'a line shows only its own')
  await ui.calls.leave(line)
  await waitUntil(() => line.signal.aborted)
  await watching
  await peersOf(two, 0)
  t.pass('leave closes the watch')
  t.absent(server.contexts.has(line.id), 'dialed twice, the worker held it once')

  const again = await ui.calls.dial(room)
  await peersOf(two, 1)
  await ui.calls.end(again)
  await waitUntil(() => again.signal.aborted && two.signal.aborted)
  await waitUntil(() => !server.contexts.has(again.id))
  t.pass('the worker lets the line go')
  await t.exception(() => ui.calls.end(again), /CLOSED/)
  await t.exception(() => ui.calls.mute(again.audio), /CLOSED/)
  const signal = [null, false, two._device, 1, {}]
  await t.exception(
    () => clientOf(room).verb(room, 'signal', signal),
    /INVALID/,
    'a signal takes a line'
  )
})

test('rpc: a UI that reloads or goes away leaves its call', async (t) => {
  const testnet = await makeTestnet(t)
  const { client } = await served(t, testnet, spec, true)
  const b = await device(t, testnet)
  const room = await ui.open(client.room, { name: 'ward' })
  const theirs = await cero.open(b.room, { invite: await ui.invite(room) })
  await waitUntil(() => theirs.database.writable)

  await ui.calls.dial(room)
  const two = await cero.calls.dial(theirs)
  await peersOf(two, 1)
  await clientOf(client).rpc.init({})
  await peersOf(two, 0)
  t.pass('a reloaded page leaves the call its old page held')

  const reopened = await ui.open(client.room, { id: room.id })
  await ui.calls.dial(reopened)
  await peersOf(two, 1)
  await ui.close(client)
  await peersOf(two, 0)
  t.pass('and so does a page that goes away')
  t.absent(two.closed)
})
