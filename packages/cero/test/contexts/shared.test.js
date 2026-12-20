import AbortController from 'bare-abort-controller'
import hid from 'hypercore-id-encoding'
import { STATUS, cero } from '../../src/index.js'
import { put, get, del, open, close, suspend, invite, watch } from '../../src/operators/index.js'
import { Storage, CeroError } from '@cero-base/core'
import { SharedContext } from '../../src/contexts/shared.js'
import { WAITS } from '../../src/lib/constants.js'
import { test, makeTestnet, spec, waitFor, joined, second, ceroOpen } from '../utils.js'

test('a cancelled background join cannot cancel a concurrent open of an admitted room', async (t) => {
  const { me } = await ceroOpen(t, { handles: { idle: 0 } })
  const room = await open(me.team, { name: 'clinic' })
  const { id } = room
  await close(room)
  const stop = new AbortController()
  const background = me.shared.hold('team', { id, signal: stop.signal })
  const opening = open(me.team, { id })
  stop.abort()
  const [held, current] = await Promise.all([background, opening])
  t.is(current.id, id, 'the room still opens')
  t.is(current, held, 'one shared room')
  await close(held)
  await put(current.messages, { text: 'kept' })
  t.is((await get(current.messages)).data[0].text, 'kept')
  await close(current)
  t.ok(current.closed, 'both holds were released')
})

test('a room: made, written in, closed, and opened again from your list', async (t) => {
  const testnet = await makeTestnet(t)
  const dir = await t.tmp()
  const opts = { bootstrap: testnet.bootstrap, handles: { idle: 0 } }
  const me = await cero(dir, spec, opts)

  const room = await open(me.team, { name: 'Builders' })
  await put(room.messages, { text: 'hi' })
  t.is((await get(me.handles, room.id)).data.name, 'Builders', 'it is in your list')
  t.is(await open(me.team, { id: room.id }), room, 'a room open is opened once')

  await close(room)
  await close(room)
  t.ok(room.closed, 'opened twice, it closes once both are closed')
  const again = await open(me.team, { id: room.id })
  t.is(
    (await get(me.handles, room.id)).data.name,
    'Builders',
    'opening it again leaves your list as it was'
  )
  t.is(
    (await get(again.messages)).data[0].text,
    'hi',
    'closed and opened again, its rows are there'
  )

  await close(me)
  t.ok(again.closed, 'closing me closes the shared contexts open under it')

  const relaunched = await cero(dir, spec, opts)
  const after = await open(relaunched.team, { id: room.id })
  await put(after.messages, { text: 'after a relaunch' })
  t.is((await get(after.messages)).data.length, 2, 'after a relaunch you still write in it')
  await close(relaunched)
})

test('an invite reader replays actions without announcing an open room', async (t) => {
  const after = ({ row, put }) => put('notes', { id: row.memberId, text: row.role })
  const extensions = [{ setup: (me) => cero.hook(me.team.promote, { after }) }]
  const { me: owner, testnet } = await ceroOpen(t, { extensions })
  const room = await open(owner.team, { name: 'Builders' })
  await cero.call(room.promote, { memberId: 'bob', role: 'member' })
  const { data: last } = await put(room.messages, { text: 'welcome' })

  const errors = []
  const onerror = (err) => errors.push(err.message)
  const { me } = await ceroOpen(t, { testnet, extensions, onerror })
  const seen = []
  const off = me.shared.each('team', (ctx) => {
    seen.push(ctx.id)
    return () => {}
  })
  const { key, encryptionKey } = room.database
  const reader = me.shared.read('team', { key, encryptionKey })
  try {
    await reader.ready()
    await waitFor(async () => (await get(reader.messages, last.id)).data)
    t.alike(errors, [])
    t.is((await get(reader.notes, 'bob')).data?.text, 'member', 'the action wrote its row')
    t.alike(seen, [], 'live room listeners stayed quiet')
    t.is(me.shared.live.length, 0, 'the reader stays out of live rooms')
  } finally {
    await reader.close()
    off()
  }
})

test('a room that is not in your list says so', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  await t.exception(open(me.team, { id: 'nothing' }), /UNKNOWN/)
  await close(me)
})

test('the same shared context opened twice at once: one context, and it closes with me', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const room = await open(me.team, { name: 'Builders' })
  await close(room)

  const [a, b] = await Promise.all([open(me.team, { id: room.id }), open(me.team, { id: room.id })])
  t.is(a, b, 'the second waited for the first')

  await close(me)
  t.ok(a.closed, 'and it closed with me')
})

test('a shared context opened twice and closed once stays open for the other', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, handles: { idle: 0 } })

  const room = await open(me.team, { name: 'Builders' })
  const again = await open(me.team, { id: room.id })
  await close(room)
  t.absent(room.closed, 'still open for the other')
  t.ok(await invite(again), 'the remaining holder can invite')
  await put(again.messages, { text: 'still here' })
  t.is((await get(again.messages)).data.length, 1)

  await close(again)
  t.ok(room.closed, 'closed once both closed it')
  await close(me)
})

test('a shared context has no suspend of its own: it sleeps with your device', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const room = await open(me.team, { name: 'Builders' })

  await t.exception(suspend(room), /INVALID: no device/)
  await close(me)
})

async function openRooms(t, idle, count, onerror) {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, {
    bootstrap: testnet.bootstrap,
    handles: { idle },
    onerror
  })
  t.teardown(() => close(me).catch(() => {}))
  const rooms = []
  for (let i = 0; i < count; i++) rooms.push(await open(me.team, { name: 'room ' + i }))
  return { me, rooms }
}

test('past handles.idle, the one let go longest ago closes, and the others stay open', async (t) => {
  const { rooms } = await openRooms(t, 2, 4)
  const [first, second, third, fourth] = rooms
  await close(first)
  await close(second)
  t.absent(first.closing, 'two nobody holds stay open')
  await close(second)
  t.absent(second.closing, 'a close nobody held it for changes nothing')
  await close(third)
  await waitFor(() => first.closed)
  t.pass('a third closed the one let go longest ago')
  t.absent(second.closing)
  t.absent(third.closing)
  await close(fourth)
  await waitFor(() => second.closed)
  t.pass('and a fourth the next')
  t.absent(third.closing)
  t.absent(fourth.closing)
})

test('one let go and opened again is the same one, and the most recently used', async (t) => {
  const { me, rooms } = await openRooms(t, 2, 3)
  const [first, second, third] = rooms
  await close(first)
  await close(second)
  const again = await open(me.team, { id: first.id })
  t.is(again, first, 'opened again, not rebuilt')
  await close(again)
  await close(third)
  await waitFor(() => second.closed)
  t.pass('the one let go before it closed')
  t.absent(first.closing, 'the one opened again stays open')
  t.absent(third.closing)
})

test('one somebody holds is never closed by the count', async (t) => {
  const { me, rooms } = await openRooms(t, 1, 3)
  const [held, second, third] = rooms
  await close(held)
  await close(held)
  await open(me.team, { id: held.id })
  await close(await open(me.team, { id: held.id }))
  await close(second)
  await close(third)
  await waitFor(() => second.closed)
  t.pass('the idle one made room')
  t.absent(held.closing, 'the held one stays')
  t.ok(await invite(held))
  await put(held.messages, { text: 'still here' })
  t.is((await get(held.messages)).data.length, 1, 'and it works')
})

test('handles.idle 0 closes with the last holder at once', async (t) => {
  const { rooms } = await openRooms(t, 0, 1)
  const [room] = rooms
  await close(room)
  t.ok(room.closed)
})

test('a watch on a room ends with its last holder, and the room stays open for the next one', async (t) => {
  const { me, rooms } = await openRooms(t, 2, 1)
  const [room] = rooms
  const owned = room._owned.size
  const also = await open(me.team, { id: room.id })
  const first = watch(room.messages)
  await also.close()
  t.absent(first.destroying, 'another holder keeps the room, with its watches')
  await room.close()
  await waitFor(() => first.destroyed)
  t.absent(room.closing, 'the room stays open')
  t.is(room._owned.size, owned, 'with no watch left on it')
  await open(me.team, { id: room.id })
  const next = watch(room.messages)
  const { data } = await new Promise((resolve) => next.once('data', resolve))
  t.alike(data, [], 'and a watch after the reopen reads')
})

test('a watch started by an extension survives the last holder and ends with the room', async (t) => {
  const { me } = await openRooms(t, 2, 0)
  let kept = null
  me.device.options.extensions.push({ open: (room) => (kept = watch(room.messages)) })
  const room = await open(me.team, { name: 'clinic' })
  const held = watch(room.messages)
  await room.close()
  await waitFor(() => held.destroyed)
  t.absent(kept.destroying, "the listener's watch is no holder's")
  const again = await open(me.team, { id: room.id })
  t.is(again, room, 'the same room, opened from idle: no second event')
  const seen = new Promise((resolve) => kept.on('data', ({ data }) => data.length && resolve(data)))
  await put(room.messages, { text: 'after' })
  t.is((await seen)[0].text, 'after', 'and it still reads')
  await room.close({ all: true })
  await waitFor(() => kept.destroyed)
  t.pass('it ends with the room')
})

test('your second device opens a shared context from your list: a seat of its own, kept, and it writes', async (t) => {
  const { alice, bob, room, theirs, opts } = await joined(t)
  const dir = await t.tmp()
  const laptop = await second(bob, dir, opts)
  await waitFor(async () => (await get(laptop.team)).data.length === 1)

  const here = await open(laptop.team, { id: theirs.id })
  t.ok(here.database.writable, 'its claim seats it')
  await put(here.messages, { text: 'from the laptop' })
  await waitFor(async () => (await get(room.messages)).data.length === 1)
  t.pass('the others read what it writes')

  const writer = hid.encode(here.database.writerKey)
  await close(laptop)
  const again = await cero(dir, spec, opts)
  const reopened = await open(again.team, { id: theirs.id })
  t.is(hid.encode(reopened.database.writerKey), writer, 'a relaunch opens it on the same writer')
  await close(again)
  await close(bob)
  await close(alice)
})

test("a reader's second device opens it too, reads, and takes no seat", async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const bob = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  await put(room.messages, { text: 'hi' })
  const theirs = await open(bob.team, { invite: await invite(room, { role: 'reader' }) })
  const laptop = await second(bob, await t.tmp(), opts)
  await waitFor(async () => (await get(laptop.team)).data.length === 1)

  const here = await open(laptop.team, { id: theirs.id })
  await waitFor(async () => (await get(here.messages)).data.length === 1)
  t.absent(here.database.writable, 'a reader holds no seat')
  t.is(here.database.length, 0, 'and appends nothing')
  await close(laptop)
  await close(bob)
  await close(alice)
})

test('an invite is answered with nobody holding its shared context: listed at once, opened again at a launch, let go once used', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const dir = await t.tmp()
  const alice = await cero(dir, spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const code = await invite(room)
  t.alike(
    (await get(alice.local.serving)).data.map((row) => row.id),
    [room.id],
    'listed by the time the invite is given'
  )
  await close(alice)

  const again = await cero(dir, spec, { ...opts, handles: { idle: 0 } })
  const bob = await cero(await t.tmp(), spec, opts)
  const theirs = await open(bob.team, { invite: code })
  t.is(theirs.id, room.id, 'answered after a relaunch, with nobody opening it')
  await waitFor(async () => (await get(again.local.serving)).data.length === 0)
  t.pass('and listed no more once its invite is used')
  await close(bob)
  await close(again)
})

test('an invite is given only once its shared context is listed to be answered', async (t) => {
  const testnet = await makeTestnet(t)
  const alice = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const room = await open(alice.team, { name: 'Builders' })
  const { store } = alice.local.serving
  const put = store.put.bind(store)
  const listing = Promise.withResolvers()
  let asked = false
  store.put = async (name, row) => {
    if (name === 'serving') await ((asked = true), listing.promise)
    return put(name, row)
  }

  let given = false
  const giving = invite(room).then((code) => (given = true) && code)
  await waitFor(async () => asked && (await get(room.invites)).data.length === 1)
  for (let turn = 0; turn < 5; turn++) await get(room.invites)
  t.absent(given, 'not while the row that opens it at the next launch is unwritten')
  listing.resolve()
  t.ok(await giving, 'given once it is')
  await close(alice)
})

test('the close that pushes one out does not wait for it, and its failure reaches onerror', async (t) => {
  const errors = []
  const { me, rooms } = await openRooms(t, 1, 2, (err) => errors.push(err))
  const [oldest, next] = rooms
  let closed = false
  const shut = oldest.database.close.bind(oldest.database)
  oldest.database.close = async () => {
    await shut()
    closed = true
    throw new Error('disk full')
  }
  await close(oldest)
  await close(next)
  t.absent(closed, 'it resolved while the one it pushed out still closes')
  await waitFor(() => errors.length)
  t.alike(
    errors.map((err) => err.message),
    ['disk full'],
    'the failure of that close reached onerror'
  )
  t.absent(next.closing, 'and the one that pushed it out stays open')
  t.not(await open(me.team, { id: oldest.id }), oldest, 'the one whose close failed opens anew')
  await close(me)
})

test('one opened again while the count still closes it opens anew, and works', async (t) => {
  const { me, rooms } = await openRooms(t, 1, 2)
  const [first, second] = rooms
  await put(first.messages, { text: 'kept' })
  await close(first)
  await close(second)
  t.ok(first.closing && !first.closed, 'pushed out, still closing')
  const again = await open(me.team, { id: first.id })
  t.not(again, first, 'opened anew')
  await waitFor(() => first.closed)
  await put(again.messages, { text: 'after' })
  const texts = (await get(again.messages)).data.map((row) => row.text).sort()
  t.alike(texts, ['after', 'kept'], 'it reads and writes')
  t.ok(await invite(again), 'and gives an invite')
  await close(me)
})

test('a room opened again while its close waits on a call opens anew, and works', async (t) => {
  const { me, rooms } = await openRooms(t, 1, 1)
  const [first] = rooms
  await put(first.messages, { text: 'kept' })
  let release = null
  const held = new Promise((resolve) => {
    release = resolve
  })
  first._stopWith(() => held)
  const ending = first.close({ all: true })
  const opening = open(me.team, { id: first.id })
  release()
  const again = await opening
  t.not(again, first, 'opened anew')
  await ending
  await put(again.messages, { text: 'after' })
  const { data } = await get(again.messages)
  t.alike(data.map((m) => m.text).sort(), ['after', 'kept'], 'it reads and writes')
})

test("with handles.idle 0 a close is its own: its failure is its caller's to hear", async (t) => {
  const { me, rooms } = await openRooms(t, 0, 1)
  const [broken] = rooms
  const shut = broken.database.close.bind(broken.database)
  broken.database.close = async () => {
    await shut()
    throw new Error('disk full')
  }
  await t.exception(close(broken), /disk full/)
  await close(me)
})

// someone with a shared context and an invite any number may use, and another who keeps none idle
async function inviting(t) {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const code = await invite(room, { reuse: true })
  const bob = await cero(await t.tmp(), spec, { ...opts, handles: { idle: 0 } })
  return { alice, bob, code }
}

test('two joins of one invite at once each hold the shared context: one closing leaves it to the other', async (t) => {
  const { alice, bob, code } = await inviting(t)
  const [first, second] = await Promise.all([
    open(bob.team, { invite: code }),
    open(bob.team, { invite: code })
  ])
  t.is(first, second, 'the one context')
  await close(first)
  t.absent(second.closing, 'still open for the other')
  t.ok(await invite(second))
  await close(second)
  t.ok(second.closed, 'the last close closes it')
  await close(bob)
  await close(alice)
})

test('joining one this device already holds adds a hold', async (t) => {
  const { alice, bob, code } = await inviting(t)
  const first = await open(bob.team, { invite: code })
  const again = await open(bob.team, { invite: code })
  t.is(again, first)
  await close(again)
  t.absent(first.closing, 'the first join still holds it')
  await close(first)
  t.ok(first.closed)
  await close(bob)
  await close(alice)
})

test('your close closes the idle ones with you, and the held', async (t) => {
  const { me, rooms } = await openRooms(t, 2, 3)
  const [held, first, second] = rooms
  await close(first)
  await close(second)
  t.absent(first.closing || second.closing, 'idle')
  await close(me)
  t.ok(first.closed && second.closed, 'the idle ones closed with you')
  t.ok(held.closed, 'and the held one')
})

test('a close step that runs past its limit is named to onerror, and the close waits for it', async (t) => {
  const errors = []
  const { me, rooms } = await openRooms(t, 2, 1, (err) => errors.push(err))
  const limit = WAITS.close
  WAITS.close = 20
  t.teardown(() => {
    WAITS.close = limit
  })

  let release = null
  const held = new Promise((resolve) => {
    release = resolve
  })
  const shut = me.device.network.close.bind(me.device.network)
  me.device.network.close = () => held.then(shut)

  const closing = me.close()
  const late = () => errors.find((err) => err.message.includes('the network'))
  await waitFor(late)
  t.is(late().code, 'TIMEOUT')
  t.ok(rooms[0].closed, 'the steps before it ran')
  t.absent(me.closed, 'the close still waits for the step')

  release()
  await closing
  t.ok(me.closed)
  t.is(errors.filter((err) => err.message.includes('the network')).length, 1, 'named once')
})

test("a watch ends when its context closes: a shared context's with it, yours with you", async (t) => {
  const { me, rooms } = await openRooms(t, 0, 1)
  const [room] = rooms
  const theirs = watch(room.messages)
  const mine = watch(me.messages)
  await Promise.all(
    [theirs, mine].map((stream) => new Promise((resolve) => stream.once('data', resolve)))
  )

  await close(room)
  await waitFor(() => theirs.destroyed)
  t.ok(watch(room.messages).destroying, 'one asked for after its close ends at once')
  t.absent(mine.destroyed, 'yours goes on')
  await close(me)
  await waitFor(() => mine.destroyed)
  t.pass('until you close')
})

test('a device of a member is taken out of a shared context by its row', async (t) => {
  const { alice, bob, room } = await joined(t)
  const { data: devices } = await get(room.devices)
  const his = devices.find((row) => row.memberId === bob.identity.id)
  await del(room.devices, his.id)
  t.absent((await get(room.devices, his.id)).data, 'its row is gone')
  await close(bob)
  await close(alice)
})

test('a newer invite takes the place of one still waiting for its answer: the older open ends, the newer lands', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const bob = await cero(await t.tmp(), spec, opts)

  const older = open(bob.team, { invite: await invite(room, { confirm: true }) })
  older.catch(() => {})
  await waitFor(async () => (await get(room.requests)).data.length === 1)
  const mine = await open(bob.team, { invite: await invite(room) })
  t.is(mine.id, room.id, 'in, with the newer one')
  t.is((await older.catch((err) => err)).code, 'CANCELLED', 'the older open ends cancelled')
  t.is((await get(bob.handles, room.id)).data.status, STATUS.IN)
  await waitFor(async () =>
    (await get(room.requests)).data.every((row) => row.status === STATUS.ADMITTED)
  )
  t.pass('and the request it left is taken back')
  await close(bob)
  await close(alice)
})

test('a shared context open here stays the one found by its id when another of that id closes', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const room = await open(me.team, { name: 'Builders' })
  me.shared._forget({ id: room.id })
  t.is(await open(me.team, { id: room.id }), room, 'the one open is the one opened')
  await close(me)
})

test('one kept to answer joins that is on your list no more: a failure to drop its row is reported, not thrown', async (t) => {
  const testnet = await makeTestnet(t)
  const dir = await t.tmp()
  const opts = { bootstrap: testnet.bootstrap }
  const me = await cero(dir, spec, opts)
  await put(me.local.serving, { id: 'gone', type: 'team' })
  await close(me)

  const { del: drop } = Storage.prototype
  Storage.prototype.del = function (name, id) {
    return name === 'serving' ? Promise.reject(new Error('disk')) : drop.call(this, name, id)
  }
  t.teardown(() => (Storage.prototype.del = drop))
  const errors = []
  const again = await cero(dir, spec, { ...opts, onerror: (err) => errors.push(err.message) })
  await waitFor(() => errors.includes('disk'))
  t.pass('the app hears of it')
  await close(again)
})

test('a device turned away again on its new writer is not tried a third time', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, handles: { idle: 0 } })
  const room = await open(me.team, { name: 'Builders' })
  await close(room)

  const { _seat, _standBeside } = SharedContext.prototype
  const restore = () => Object.assign(SharedContext.prototype, { _seat, _standBeside })
  t.teardown(restore)
  let seats = 0
  SharedContext.prototype._seat = async () => {
    seats++
    throw CeroError.DENIED('spent')
  }
  SharedContext.prototype._standBeside = async () => true
  const refused = await open(me.team, { id: room.id }).catch((err) => err)
  t.is(refused.code, 'DENIED')
  t.is(seats, 2, 'once, and once more on a new writer')

  restore()
  t.is((await open(me.team, { id: room.id })).id, room.id, 'and it opens after')
  await close(me)
})
