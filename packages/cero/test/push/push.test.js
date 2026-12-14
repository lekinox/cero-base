import test from 'brittle'
import b4a from 'b4a'
import { encode, createNotification } from 'blind-push'
import BlindPeer from 'blind-peer'
import BlindPushGateway from 'blind-push-gateway'
import ProtomuxRpcRouter from 'protomux-rpc-router'
import HyperDHT from 'hyperdht'
import { Duplex } from 'streamx'
import { cero } from '../../src/index.js'
import * as push from '../../src/push/index.js'
import { Topics } from '../../src/push/topics.js'
import { firebase } from '../../src/push/firebase.js'
import * as operators from '../../src/operators/index.js'
import { makeTestnet, spec, waitFor, second, joined, member } from '../utils.js'

const { get, put, set, del, open, close, leave, suspend, resume, rotate, invite } = operators

const topicOf = (ctx) => b4a.toHex(ctx.database.discoveryKey)
const listed = async (me) => (await get(me.topics)).data

test('push verification waits for the pending topic refresh before reading writers', async (t) => {
  const order = []
  const storage = {
    store: {},
    async get() {
      order.push('read')
      return { data: null }
    }
  }
  const database = { since: async () => ({ changes: [], settle: () => order.push('saved') }) }
  const topics = new Topics({ database, handles: { name: 'handles' }, device: { storage } })
  const payload = encode({ version: 1, payload: b4a.alloc(1), discoveryKey: b4a.alloc(32) })
  const reading = Promise.all([topics.follow(), topics.read(payload)])
  payload.fill(0)
  await reading
  t.alike(order, ['saved', 'read'])
  t.is(await topics.read(null), null, 'a missing payload has no match')
  t.is(await topics.read(b4a.alloc(0)), null, 'an empty payload has no match')

  const failure = new Error('topic refresh failed')
  database.since = async () => {
    throw failure
  }
  t.is(await topics.follow().catch((err) => err), failure, 'the refresh reports its own error')
  const valid = encode({ version: 1, payload: b4a.alloc(1), discoveryKey: b4a.alloc(32) })
  t.is(await topics.read(valid), null)
  t.alike(order, ['saved', 'read', 'read'], 'verification can still read committed writer changes')
})

// the push a mirror builds for what `writer` last wrote, about `ctx`
const pushOf = async (writer, ctx) => {
  const about = { roomKey: ctx.database.key, extra: b4a.from('messages') }
  return encode(await createNotification(writer.database.bee.local, about))
}

test('your topics follow your list: one for each shared context you are in, shown with none of its keys, gone when you leave', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const room = await open(me.team, { name: 'clinic' })
  await waitFor(async () => (await listed(me)).length === 1)
  const shown = { id: topicOf(room), handle: room.id, type: 'team', name: 'clinic' }
  t.alike(await listed(me), [shown], 'what a messaging service is told to follow')
  t.alike((await get(me.topics, shown.id)).data, shown, 'and one by its id')
  const kept = async () => (await get(me.local.topics, shown.id)).data
  await waitFor(async () => (await kept()).writers?.byteLength === 32)
  t.ok((await kept()).encryptionKey, 'kept here with its key and who may write')

  const resets = []
  const { since } = me.database
  me.database.since = async (...args) => {
    const out = await since.apply(me.database, args)
    resets.push(out.reset)
    return out
  }
  const seen = []
  const stream = operators.watch(me.topics)
  stream.on('data', ({ data }) => seen.push(data.length))
  const other = await open(me.team, { name: 'other' })
  await waitFor(() => seen.at(-1) === 2)
  await put(me.local.tasks, { text: 'another table of the device' })
  await leave(other)
  await leave(room)
  await waitFor(() => seen.at(-1) === 0)
  t.alike(seen, [1, 2, 1, 0], 'a watch says each change of them, and nothing else')
  t.ok(resets.length && !resets.includes(true), 'each pass went on from where the last ended')
  stream.destroy()
  await close(me)
})

test('a second device of yours lists the topic of a shared context it never opened', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const room = await open(phone.team, { name: 'clinic' })
  const laptop = await second(phone, await t.tmp(), opts)
  await waitFor(async () => (await listed(laptop)).length === 1)
  t.is((await listed(laptop))[0].id, topicOf(room))
  await close(laptop)
  await close(phone)
})

test('who may write to a shared context is read once this device has its seat, never while it joins', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const bob = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'clinic' })
  const topics = bob.topics.store
  const read = topics._writers
  const seated = []
  topics._writers = (ctx, ...rest) => {
    seated.push(ctx.database.writable)
    return read.call(topics, ctx, ...rest)
  }
  const theirs = await open(bob.team, { invite: await invite(room) })
  await topics.follow()
  t.ok(seated.length > 0, 'its writers were read')
  t.absent(seated.includes(false), 'and not before the seat was taken')
  t.is((await listed(bob))[0].id, topicOf(theirs))
  await close(bob)
  await close(alice)
})

test('a push about a shared context you are in reads with the row it brings; a forged one, or one about a context not yours, reads as nothing', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)
  await waitFor(async () => (await listed(bob)).length === 1)
  await bob.device.network.suspend()
  await put(room.messages, { text: 'hi' })
  const payload = await pushOf(room, room)

  const { row, ...hit } = await push.verify(bob, payload)
  t.is(row.text, 'hi', 'the row rode along, and this device read it with the keys it keeps')
  t.alike(hit, { id: theirs.id, type: 'team', name: 'Builders', newer: true, ref: 'messages' })
  const { team } = spec.handles
  const newer = () => {
    throw new Error('written by a newer release')
  }
  spec.handles.team = { ...team, dispatch: { decode: newer } }
  t.alike(
    await push.verify(bob, payload),
    { ...hit, row: null },
    'a row this release cannot read is a push with no row'
  )
  spec.handles.team = team
  t.is(await push.verify(bob, b4a.from('garbage')), null, 'what is no push')
  const other = await open(alice.team, { name: 'elsewhere' })
  await put(other.messages, { text: 'not for bob' })
  t.is(
    await push.verify(bob, await pushOf(other, other)),
    null,
    'a push about a context this device does not hold'
  )
  await bob.device.network.resume()

  await suspend(bob)
  await t.exception(push.verify(bob, payload), /suspended/, 'suspended, nothing is read')
  await resume(bob)
  await close(bob)
  await close(alice)
})

test('held here and never handed to the app, a shared context still leaves who may write as this device last had it', async (t) => {
  const { alice, bob, room, theirs, opts } = await joined(t, { maxIdleOpen: 0 })
  const { me: carol, ctx: hers } = await member(t, room, opts)
  await waitFor(async () => (await get(hers.status)).data.writable)
  await put(hers.messages, { text: 'from carol' })
  const payload = await pushOf(hers, room)
  await waitFor(async () => (await push.verify(bob, payload))?.row?.text === 'from carol')
  const { id } = theirs
  await close(theirs)
  t.ok(await push.verify(bob, payload), 'closed here, her push still reads')

  await set(room.members, { id: carol.identity.id, role: 'reader' })
  const held = await bob.shared.hold('team', { id })
  await waitFor(async () => (await get(held.members, carol.identity.id)).data.role === 'reader')
  await held.close({ idle: false })
  t.is(
    await push.verify(bob, payload),
    null,
    'set to reader while it was only held, hers reads as nothing'
  )
  await Promise.all([bob, carol, alice].map(close))
})

test('a push is read only from who may write: not from a member set to reader, nor from one taken out, as this device last had it', async (t) => {
  const { alice, bob, room, theirs, opts } = await joined(t)
  const { me: carol, ctx: hers } = await member(t, room, opts)
  await waitFor(async () => (await get(hers.status)).data.writable)
  await put(hers.messages, { text: 'from carol' })
  const payload = await pushOf(hers, room)
  await waitFor(async () => (await push.verify(bob, payload))?.row?.text === 'from carol')
  t.pass('seated after bob listed the topic, her push reads')

  const role = (given) => set(room.members, { id: carol.identity.id, role: given })
  const { storage } = bob.device
  const kept = []
  const write = storage.put
  storage.put = (name, row) => write.call(storage, name, row, kept.push(name))
  await role('admin')
  await waitFor(async () => (await get(theirs.members, carol.identity.id)).data.role === 'admin')
  await bob.topics.store.follow()
  t.absent(kept.includes('topics'), 'a change that leaves who writes as it was writes nothing here')
  storage.put = write
  await role('reader')
  await waitFor(async () => (await push.verify(bob, payload)) === null)
  t.pass('set to reader, it reads as nothing')
  await role('member')
  await waitFor(() => push.verify(bob, payload))
  t.pass('set back, it reads again')

  await del(room.members, carol.identity.id)
  await waitFor(async () => (await push.verify(bob, payload)) === null)
  await waitFor(async () => (await listed(carol)).length === 0)
  t.pass('taken out, her own device follows its topic no more')
  await put(theirs.messages, { text: 'from bob' })
  const own = await pushOf(theirs, room)
  t.ok(await push.verify(bob, own), 'taken out, hers reads as nothing, and his own still reads')

  const { dir } = bob.device
  const [topic, id] = [topicOf(theirs), theirs.id]
  await Promise.all([bob, carol, alice].map(close))
  const again = await cero(dir, spec, opts)
  t.ok(
    await push.verify(again, own),
    'at the next launch, with the context closed: from the row this device kept'
  )
  t.is(await push.verify(again, payload), null, 'and she is still out')

  const { data: row } = await get(again.local.topics, topic)
  await put(again.local.topics, { ...row, writers: null })
  t.is(await push.verify(again, own), null, 'a row a kill left with nobody to write reads nothing')
  await open(again.team, { id })
  await waitFor(() => push.verify(again, own))
  t.pass('and is whole again once its context opens, with nobody online')
  await close(again)
})

// carol is taken out of what bob holds, and bob closes in the same tick her removal lands there
async function closedOnRemoval(t, closing) {
  const errors = []
  const launch = { maxIdleOpen: 0, onerror: (err) => errors.push(err) }
  const { alice, bob, room, theirs, opts } = await joined(t, launch)
  const { me: carol, ctx: hers } = await member(t, room, opts)
  await waitFor(async () => (await get(hers.status)).data.writable)
  await put(hers.messages, { text: 'from carol' })
  await put(theirs.messages, { text: 'from bob' })
  const [payload, own] = [await pushOf(hers, room), await pushOf(theirs, room)]
  await waitFor(() => push.verify(bob, payload))

  let closed = null
  theirs.database.on('update', (tables) => {
    if (tables.has('members') || tables.has('*')) closed ??= closing(bob, theirs)
  })
  await del(room.members, carol.identity.id)
  await waitFor(() => closed !== null)
  await closed
  const { database } = theirs
  database.emit('update', new Set(['members']))
  if (!bob.closing) await bob.topics.store.follow()
  t.alike(errors, [], 'closed, a change that lands late is followed by nothing')
  const { dir } = bob.device
  await close(bob)
  const again = await cero(dir, spec, opts)
  t.is(
    await push.verify(again, payload),
    null,
    'her push reads as nothing from the row this device kept'
  )
  t.ok(await push.verify(again, own), 'and his own still reads')
  await Promise.all([again, carol, alice].map(close))
}

test('a removal that lands just before the context closes is in what this device keeps', (t) =>
  closedOnRemoval(t, (me, ctx) => close(ctx)))

test('a removal that lands just before you close is in what this device keeps', (t) =>
  closedOnRemoval(t, (me) => close(me)))

test('a pass that fails is heard, and the launch after starts over: it writes what was missed, and drops a topic your list has no more', async (t) => {
  const testnet = await makeTestnet(t)
  const errors = []
  const opts = { bootstrap: testnet.bootstrap, onerror: (err) => errors.push(err) }
  const dir = await t.tmp()
  const me = await cero(dir, spec, opts)
  const room = await open(me.team, { name: 'clinic' })
  await waitFor(async () => (await listed(me)).length === 1)
  const { data: kept } = await get(me.local.topics, topicOf(room))
  await put(me.local.topics, { ...kept, id: 'ab'.repeat(32), handle: 'left by a pass cut short' })

  me.topics.store._row = () => {
    throw new Error('disk')
  }
  const other = await open(me.team, { name: 'other' })
  await waitFor(() => errors.length > 0)
  const wanted = [topicOf(room), topicOf(other)].sort().join()
  await close(me)

  const again = await cero(dir, spec, opts)
  await waitFor(
    async () =>
      (await listed(again))
        .map((row) => row.id)
        .sort()
        .join() === wanted
  )
  t.pass('at the next launch both are listed, and the stray one is gone')
  t.ok(
    errors.every((err) => err.message === 'disk'),
    'and nothing else went wrong'
  )
  await close(again)
})

test('a push written after a rotation reads with the keys your list carries', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)
  await rotate(room)
  await waitFor(() => theirs.database.keyring.seq === 1)
  await waitFor(async () => (await get(bob.local.topics, topicOf(room))).data?.epochs)
  await bob.device.network.suspend()
  await put(room.messages, { text: 'after the key turned' })
  const hit = await push.verify(bob, await pushOf(room, room))
  t.is(hit.row?.text, 'after the key turned')
  await bob.device.network.resume()
  await close(bob)
  await close(alice)
})

// alice wrote while bob's device was away: the push about it, and bob's folder, locked with a key
async function away(t, text) {
  const storageKey = b4a.alloc(32, 7)
  const scene = await joined(t, { storageKey })
  const { bob, room } = scene
  await waitFor(async () => (await listed(bob)).length === 1)
  await bob.device.network.suspend()
  await put(room.messages, { text })
  return { ...scene, storageKey, dir: bob.device.dir, payload: await pushOf(room, room) }
}

test('read from the folder itself: beside the app while it is open, and once it closed; what is no push, no folder, or a folder with no key reads as nothing', async (t) => {
  const { alice, bob, opts, dir, payload, storageKey } = await away(t, 'while bob sleeps')
  const live = await push.verify(bob, payload)
  t.is(live.row.text, 'while bob sleeps')
  t.alike(
    await push.receive(dir, spec, payload, { storageKey }),
    live,
    'beside the app, what the app reads'
  )
  await close(bob)
  t.alike(await push.receive(dir, spec, payload, { storageKey }), live, 'and with the app closed')
  t.is(
    await push.receive(dir, spec, payload),
    null,
    'not without the key the folder is locked with'
  )
  t.is(
    await push.receive(dir, spec, b4a.from('garbage'), { storageKey }),
    null,
    'not what is no push'
  )
  t.is(
    await push.receive(await t.tmp(), spec, payload),
    null,
    'not from a folder that holds nobody'
  )
  t.is(await push.receive(undefined, spec, payload), null, 'not with no folder named')
  await close(await cero(dir, spec, opts))
  t.pass('and the folder opens after')
  await close(alice)
})

// one push handed to the worker as the OS hands it, and what it answers
function asked(start, request) {
  return new Promise((resolve) => {
    const answer = (data, cb) => cb(null, resolve(JSON.parse(b4a.toString(data))))
    const ipc = new Duplex({ write: answer })
    start(ipc)
    ipc.push(b4a.from(request))
  })
}

test('the push worker: a push about rows this device has not is handed to show, and the OS gets what show returns, or nothing', async (t) => {
  const { alice, bob, theirs, dir, payload, storageKey } = await away(t, 'ping')
  t.exception(() => push.push(spec), /show/, 'the app says what to show')
  const base64 = (bytes) => b4a.toString(bytes, 'base64')
  const request = JSON.stringify({
    storage: dir,
    storageKey: base64(storageKey),
    payload: base64(payload)
  })

  const shown = push.push(spec, (hit) => ({ title: hit.name, body: hit.row.text }))
  t.alike(await asked(shown, request), { title: 'Builders', body: 'ping' }, 'what show returned')
  const silent = push.push(spec, () => undefined)
  t.alike(await asked(silent, request), {}, 'nothing returned, nothing to show')
  const broken = push.push(spec, () => {
    throw new Error('boom')
  })
  t.alike(
    await asked(broken, request),
    {},
    'a show that throws shows nothing, and the OS has its answer'
  )

  const never = push.push(spec, () => t.fail('never asked'))
  t.alike(await asked(never, 'not json'), {}, 'what is no request')
  t.alike(await asked(never, JSON.stringify({ payload: base64(payload) })), {}, 'no folder named')
  await bob.device.network.resume()
  await waitFor(async () => (await get(theirs.messages)).data.length === 1)
  t.alike(await asked(never, request), {}, 'a push about rows this device already has is not shown')
  await close(bob)
  await close(alice)
})

test('firebase: its messaging, as the service connect takes', async (t) => {
  const calls = []
  let deliver = null
  const service = firebase({
    subscribeToTopic: async (topic) => calls.push('on ' + topic),
    unsubscribeFromTopic: async (topic) => calls.push('off ' + topic),
    onMessage: (fn) => (deliver = fn) && (() => (deliver = null))
  })
  await service.subscribe('a')
  await service.unsubscribe('a')
  t.alike(calls, ['on a', 'off a'], 'a topic followed, and let go')

  const got = []
  const off = service.on('push', (payload) => got.push(b4a.toString(payload)))
  deliver({ data: { payload: b4a.toString(b4a.from('a push'), 'base64') } })
  deliver({ data: {} })
  t.alike(
    got,
    ['a push'],
    'a message that carries a push is handed over as bytes, any other is left'
  )
  off()
  t.is(deliver, null, 'and its off ends it')
})

test('a write to a table that asks for it is pushed through your mirror, and reads on a device that was away', async (t) => {
  const testnet = await makeTestnet(t)
  const { bootstrap } = testnet
  const dht = new HyperDHT({ bootstrap })
  const sent = []
  const send = async (message) => sent.push(message)
  const gateway = new BlindPushGateway(dht, new ProtomuxRpcRouter(), { send })
  await gateway.ready()
  const mirror = new BlindPeer(await t.tmp(), { bootstrap, pushGatewayKeys: [gateway.publicKey] })
  await mirror.listen()
  t.teardown(() =>
    mirror
      .close()
      .then(() => gateway.close())
      .then(() => dht.destroy())
  )

  const alice = await cero(await t.tmp(), spec, { bootstrap, mirrors: [mirror.publicKey] })
  const room = await open(alice.team, { name: 'clinic' })
  const bob = await cero(await t.tmp(), spec, { bootstrap })
  const theirs = await open(bob.team, { invite: await invite(room) })
  await waitFor(async () => (await get(theirs.status)).data.writable)
  await waitFor(() => !room.database.pushing)
  const before = sent.length

  await put(room.notes, { text: 'quiet' })
  t.absent(room.database.pushing, 'a table that does not ask sends nothing')
  await bob.device.network.suspend()
  await put(room.messages, { text: 'hi' })
  await waitFor(() => sent.length > before)
  const hit = await push.verify(bob, b4a.from(sent.at(-1).android.data.payload, 'base64'))
  t.alike(
    [hit.ref, hit.row.text, hit.newer],
    ['messages', 'hi', true],
    'sent by the mirror, read here'
  )
  await bob.device.network.resume()
  await close(bob)
  await close(alice)
})
