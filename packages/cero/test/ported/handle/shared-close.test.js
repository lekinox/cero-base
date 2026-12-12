import test from 'brittle'

import { open, invite, watch, put, get } from '../../../src/operators/index.js'
import { makeTestnet, openHandle, waitUntil } from '../helpers/index.js'
import { waits } from '../../../src/lib/constants.js'

test.configure({ timeout: 45000 })

// One device, one room, two holders (a screen and a background task). cero hands both the same handle; when one
// is done and closes it, the other must keep working
test('a room opened twice and closed once still works for the other holder', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  await a.me.database.bootstrap({ name: 'owner-root' })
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

// a device that keeps `maxIdleOpen` rooms nobody holds, with `count` rooms it made and still holds
async function rooms(t, maxIdleOpen, count, onerror) {
  const { me } = await openHandle(t, { opts: { maxIdleOpen, onerror } })
  const made = []
  for (let i = 0; i < count; i++) made.push(await open(me.team, { name: `room ${i}` }))
  return { me, made }
}

test('past maxIdleOpen, the room let go longest ago closes and the others stay open', async (t) => {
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
  const owned = room._given.length
  const also = await open(me.team, { id: room.id })
  const first = watch(room.messages)
  await also.close()
  t.absent(first.destroying, 'another holder keeps the room, with its watches')
  await room.close()
  await waitUntil(() => first.destroyed)
  t.absent(room.closing, 'the room stays open')
  t.is(room._given.length, owned, 'with no watch left on it')
  await open(me.team, { id: room.id })
  const next = watch(room.messages)
  const { data } = await new Promise((resolve) => next.once('data', resolve))
  t.alike(data, [], 'and a watch after the reopen reads')
})

test("a watch a 'handle' listener starts as it runs follows the room through its holders' last close", async (t) => {
  const { me } = await rooms(t, 2, 0)
  let kept = null
  // an extension's open(ctx) is what the 'handle' event was: it runs for each one opened from here on
  me.device.options.extensions.push({ open: (room) => (kept = watch(room.messages)) })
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
  await room.close({ all: true })
  await waitUntil(() => kept.destroyed)
  t.pass('it ends with the room')
})

test('the close that pushes a room out does not wait for it, and its failure reaches onerror', async (t) => {
  const errors = []
  const { made } = await rooms(t, 1, 2, (err) => errors.push(err))
  const [oldest, next] = made
  let closed = false
  const close = oldest.database.close.bind(oldest.database)
  oldest.database.close = async () => {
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
  // what a call's line gives its context: the part its close waits on first, the hangup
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

test('maxIdleOpen 0 closes with the last holder at once', async (t) => {
  const { made } = await rooms(t, 0, 2)
  const [room, broken] = made
  await room.close()
  t.ok(room.closed)
  // its own close, so its failure is the caller's
  const close = broken.database.close.bind(broken.database)
  broken.database.close = async () => {
    await close()
    throw new Error('disk full')
  }
  const err = await broken.close().catch((e) => e)
  t.is(err?.message, 'disk full')
})

// an owner with a room and its code, and a second device to join it (maxIdleOpen 0: a let-go room closes at once)
async function joining(t) {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  await a.me.database.bootstrap({ name: 'owner-root' })
  const room = await open(a.me.team, { name: 'clinic' })
  const code = await invite(room, { reuse: true })
  const b = await openHandle(t, { testnet, opts: { maxIdleOpen: 0 } })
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
  const limit = waits.close
  waits.close = 20
  t.teardown(() => {
    waits.close = limit
  })

  let release = null
  const held = new Promise((resolve) => {
    release = resolve
  })
  const close = me.device.network.close.bind(me.device.network)
  me.device.network.close = () => held.then(close)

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
