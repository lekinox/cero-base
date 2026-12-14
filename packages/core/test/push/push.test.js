import test from 'brittle'
import pkg from '../../package.json' with { type: 'json' }
import b4a from 'b4a'
import HypercoreStorage from 'hypercore-storage'

import { encode, createNotification } from 'blind-push'
import crypto from 'hypercore-crypto'

import { verify, decrypt, topic } from '../../src/push/index.js'
import { wrap } from '../../src/database/envelope.js'
import { Invite } from '../../src/pairing/invite.js'
import { sealJoin } from '../../src/pairing/index.js'
import {
  makeTestnet,
  makeGateway,
  makeBlindPeer,
  makePeer,
  waitFor,
  waitForConnection,
  waitForMirrored
} from '../helpers/index.js'

test.configure({ timeout: 60000 })

test('push: bundlers keep epoch decryption when only the push entry is imported', (t) => {
  const encryption = pkg.exports['./database/encryption'].default
  t.ok(
    Array.isArray(pkg.sideEffects) && pkg.sideEffects.includes(encryption),
    'the module installs the Autobee epoch handlers'
  )
})

const handle = (db) => ({ id: 'room', key: db.key, writers: [db.writerKey] })

// a writer with a mirror behind a gateway, and a reader of its database that holds the writer's core
async function pair(t, opts = {}) {
  const testnet = await makeTestnet(t)
  const gateway = await makeGateway(t, testnet)
  const peer = await makeBlindPeer(t, testnet, { pushGatewayKeys: [gateway.key] })
  const mirror = peer.publicKey
  gateway.indexes = []
  peer.on('notification-rx', (request) => gateway.indexes.push(request.block.index))
  const a = await makePeer(t, testnet, { mirrors: [mirror], push: true, ...opts })
  await a.db.bootstrap({ name: 'a' })
  const b = await makePeer(t, testnet, {
    identity: a.identity,
    topic: a.topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await b.db.bootstrap({ recovering: true })
  await Promise.all([waitForConnection(a.network), waitForConnection(b.network)])
  await waitForMirrored(a.db)
  // the bootstrap writes pushed too: count from here
  await waitFor(() => !a.db.pushing)
  gateway.before = gateway.sent.length
  return { gateway, a, b }
}

const last = (gateway) => b4a.from(gateway.sent.at(-1).android.data.payload, 'base64')

test('push: a write reaches the gateway, the reader verifies it as newer, then as seen', async (t) => {
  const { gateway, a, b } = await pair(t)
  await b.network.suspend()
  await a.db.put('messages', { text: 'hi' })
  await waitFor(() => gateway.sent.length === gateway.before + 1)
  t.is(gateway.sent.at(-1).topic, b4a.toHex(a.db.discoveryKey), 'sent to the handle topic')
  const payload = last(gateway)

  const room = { ...handle(a.db), key: b4a.alloc(32) }
  t.is(await verify(b.store.storage, payload, [room]), null)
  room.key.set(a.db.key)
  const hit = await verify(b.store.storage, payload, [room])
  t.is(hit.id, 'room')
  t.ok(hit.newer, 'the reader is behind')
  t.is(hit.ref, 'messages', 'the push names the ref')
  room.key.fill(0)
  t.is(await verify(b.store.storage, payload, [room]), null, 'a reused key no longer matches')

  await b.network.resume()
  await waitFor(async () => (await b.db.get('messages')).data.length === 1)
  const again = await verify(b.store.storage, payload, [handle(a.db)])
  t.absent(again.newer, 'a replay proves nothing new')
})

test('push: a closed device verifies from its storage opened read-only', async (t) => {
  const { gateway, a, b } = await pair(t)
  await b.network.suspend()
  await a.db.put('messages', { text: 'while b sleeps' })
  await waitFor(() => gateway.sent.length === gateway.before + 1)
  const payload = last(gateway)

  const dir = b.store.storage.path
  await b.db.close()
  await b.network.close()
  await b.store.close()
  const storage = new HypercoreStorage(dir, { readOnly: true })
  await storage.ready()
  t.teardown(() => storage.close(), { order: 4 })

  const hit = await verify(storage, payload, [handle(a.db)])
  t.ok(hit?.newer, 'verified cold')
})

test('push: an unknown handle, a tampered payload and garbage all read as nothing', async (t) => {
  const { gateway, a, b } = await pair(t)
  await b.network.suspend()
  await a.db.put('messages', { text: 'x' })
  await waitFor(() => gateway.sent.length === gateway.before + 1)
  const payload = last(gateway)

  t.is(await verify(b.store.storage, payload, []), null, 'not a handle of this device')
  t.is(
    await verify(b.store.storage, payload, [{ id: 'room', key: a.db.key }]),
    null,
    'a handle given with no writers accepts none'
  )
  const tampered = b4a.from(payload)
  tampered[tampered.length - 1] ^= 1
  t.is(await verify(b.store.storage, tampered, [handle(a.db)]), null, 'tampered')
  t.is(await verify(b.store.storage, b4a.from('garbage'), [handle(a.db)]), null, 'garbage')
  const short = encode({
    discoveryKey: crypto.discoveryKey(a.db.key),
    payload: b4a.alloc(3),
    version: 3
  })
  t.is(
    await verify(b.store.storage, short, [handle(a.db)]),
    null,
    'a payload too short to hold a proof'
  )
})

test('push: a payload names its topic, one that does not decode names none', (t) => {
  const discoveryKey = crypto.discoveryKey(b4a.alloc(32, 1))
  const payload = encode({ discoveryKey, payload: b4a.alloc(3), version: 3 })
  t.is(topic(payload), b4a.toHex(discoveryKey), 'the string a device subscribes to')
  t.is(topic(b4a.from('garbage')), null)
})

test('push: a burst of writes is at most two pushes, the last at the latest block', async (t) => {
  const { gateway, a } = await pair(t)
  await Promise.all([1, 2, 3, 4, 5].map((n) => a.db.put('messages', { text: `m${n}` })))
  await waitFor(() => gateway.sent.length > gateway.before && !a.db.pushing)
  const pushes = gateway.sent.length - gateway.before
  t.ok(pushes <= 2, `${pushes} pushes for five writes`)
  t.is(new Set(gateway.indexes).size, gateway.indexes.length, 'no block pushed twice')
})

test('push: a write while the network sleeps pushes at resume', async (t) => {
  const { gateway, a } = await pair(t)
  const listening = () => a.network.listenerCount('resume')
  t.is(listening(), 0, 'an idle room has no resume listener')
  await a.network.suspend()
  await a.db.put('messages', { text: 'queued' })
  await a.db.put('messages', { text: 'latest' })
  t.is(listening(), 1, 'two writes wait on one resume listener')
  t.is(gateway.sent.length, gateway.before, 'nothing while suspended')
  await a.network.resume()
  await waitFor(() => gateway.sent.length === gateway.before + 1 && !a.db.pushing)
  t.is(gateway.indexes.at(-1), a.db.bee.local.length - 1, 'only the latest block is pushed')
  t.is(listening(), 0, 'resuming releases the listener')
})

test('push: a push attempt outlives its database without a crash', async (t) => {
  const testnet = await makeTestnet(t)
  // a mirror nobody runs: the first attempt fails, the retry comes 5 s later
  const a = await makePeer(t, testnet, { mirrors: [crypto.randomBytes(32)], push: true })
  await a.db.bootstrap({ name: 'a' })
  await a.db.put('messages', { text: 'to nobody' })
  const { db } = a
  await db.close()
  await waitFor(() => !db.pushing, { timeout: 20000 })
  t.pass('the retry found a closed database and stopped')
})

test('push: a write to a ref that declares no push sends nothing', async (t) => {
  const { gateway, a } = await pair(t)
  await a.db.put('tasks', { title: 'quiet' })
  t.absent(a.db.pushing, 'tasks declares no push')
  const pushed = await waitFor(() => gateway.sent.length > gateway.before, { timeout: 2000 }).catch(
    () => false
  )
  t.absent(pushed, 'nothing sent')
  await a.db.put('messages', { text: 'loud' })
  await waitFor(() => gateway.sent.length === gateway.before + 1)
  t.pass('a ref that declares push still does')
})

test('push: nothing without mirrors, nothing from a database that does not push', async (t) => {
  const testnet = await makeTestnet(t)
  const alone = await makePeer(t, testnet, { push: true })
  await alone.db.bootstrap({ name: 'alone' })
  await alone.db.put('messages', { text: 'nobody listens' })
  t.absent(alone.db.pushing, 'no mirrors, no push')

  const { gateway, a } = await pair(t, { push: false })
  await a.db.put('messages', { text: 'quiet' })
  await waitFor(() => a.db.bee.local.length > 1)
  const pushed = await waitFor(() => gateway.sent.length > gateway.before, { timeout: 2000 }).catch(
    () => false
  )
  t.absent(pushed, 'push off, nothing sent')
})

test('push: the block rides when it fits and decrypts to the op for a holder of the keys, each epoch', async (t) => {
  const { gateway, a, b } = await pair(t)
  const keys = () => ({ encryptionKey: a.db.encryptionKey, epochs: a.db.keyring.all() })
  const op = async (payload, k = keys()) => {
    const hit = await verify(b.store.storage, payload, [handle(a.db)])
    const body = await decrypt(b.store.storage, hit, k)
    return body && a.db.spec.dispatch.decode(body)
  }

  await a.db.put('messages', { text: 'hi' })
  await waitFor(() => gateway.sent.length === gateway.before + 1)
  const first = await verify(b.store.storage, last(gateway), [handle(a.db)])
  t.is(await decrypt(b.store.storage, null, keys()), null)
  t.is(first.block?.index, a.db.bee.local.length - 1, 'the block rode along, at its index')
  const decoded = await op(last(gateway))
  t.ok(decoded.name.endsWith('/add-messages'), 'the op')
  t.is(decoded.value.text, 'hi', 'with the row')
  t.is(
    await decrypt(b.store.storage, first, { encryptionKey: b4a.alloc(32) }),
    null,
    'not with another key'
  )

  await a.db.rotate()
  await a.db.put('messages', { text: 'after' })
  await waitFor(() => gateway.sent.length === gateway.before + 2)
  t.is((await op(last(gateway))).value.text, 'after', 'a rotated epoch decrypts with its entropy')
  const { encryptionKey, epochs } = keys()
  const stale = { ...epochs.at(-1), entropy: b4a.alloc(32) }
  t.is((await op(last(gateway), { encryptionKey, epochs: [stale, ...epochs] })).value.text, 'after')
  t.is(await op(last(gateway), { encryptionKey, epochs: [...epochs, stale] }), null)
  await t.exception(
    op(last(gateway), { encryptionKey, epochs: [{ ...stale, stamp: 0 }] }),
    /INVALID/
  )
  await t.exception(
    op(last(gateway), { encryptionKey, epochs: [{ ...stale, entropy: b4a.alloc(31) }] }),
    /INVALID/
  )
  t.is(
    await op(last(gateway), { encryptionKey: a.db.encryptionKey, epochs: [] }),
    null,
    'not without it'
  )

  await a.db.put('messages', { text: 'x'.repeat(8000) })
  await waitFor(() => gateway.sent.length === gateway.before + 3)
  const big = await verify(b.store.storage, last(gateway), [handle(a.db)])
  t.is(big.block, null, 'a block that does not fit stays behind')
  t.is(await decrypt(b.store.storage, big, keys()), null, 'nothing to open then')
})

// a join from the joiner's own core, as Pairing.join appends it, once it has seen `row`
async function join(db, invite, [name, id]) {
  await waitFor(async () => (await db.get(name, id)).data)
  const payload = sealJoin(invite, db.identity, db.writerKey, crypto.randomBytes(32))
  const op = db.spec.dispatch.encode(`@${db.ns}/join`, payload)
  await db.bee.append(wrap(db.version, op), { optimistic: true })
}

test('push: a core with no seat reads as nothing, a stranger with the key and a spent invite', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeer(t, testnet)
  await a.db.bootstrap({ name: 'a' })
  const peer = () =>
    makePeer(t, testnet, { topic: a.topic, key: a.db.key, encryptionKey: a.db.encryptionKey })
  const friend = await peer()
  const stranger = await peer()
  await Promise.all([a, friend, stranger].map((p) => waitForConnection(p.network)))
  const invite = Invite.create({ key: a.db.key, address: a.db.address })
  await a.db.call('add-invite', { id: b4a.toHex(invite.id), role: 'member', createdAt: 0 })
  const spent = ['members', friend.identity.id]
  await join(friend.db, invite, ['invites', b4a.toHex(invite.id)])
  await waitFor(async () => (await a.db.get(...spent)).data)
  await join(stranger.db, invite, spent)
  const refusals = () => a.db.view.find(`@${a.db.ns}/refusals`, {}).toArray()
  await waitFor(async () => (await refusals()).length === 1)

  const room = { id: 'room', key: a.db.key, writers: [a.db.writerKey, friend.db.writerKey] }
  const push = async (db) =>
    encode(await createNotification(db.bee.local, { roomKey: a.db.key, extra: b4a.from('x') }))
  t.ok(await verify(a.store.storage, await push(friend.db), [room]), 'a seated writer verifies')
  t.is(
    await verify(a.store.storage, await push(stranger.db), [room]),
    null,
    'her core is stored here, and still reads as nothing'
  )
})
