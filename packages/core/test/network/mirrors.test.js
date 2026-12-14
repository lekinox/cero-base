import test from 'brittle'
import b4a from 'b4a'

import { Database } from '../../src/database/index.js'
import { Identity } from '../../src/identity/index.js'
import { Network } from '../../src/network/index.js'
import { makeStore, makeTestnet, makeMirror, waitFor, waitForMirrored } from '../helpers/index.js'
import { spec } from '../fixtures/spec/index.js'

test.configure({ timeout: 90000 })

async function peer(t, testnet, opts = {}) {
  const store = opts.store || (await makeStore(t, { columnFamilies: ['cero/local'] })).store
  const identity = opts.identity || new Identity()
  await identity.ready()
  const network = new Network({ bootstrap: testnet.bootstrap, store, mirrors: opts.mirrors })
  await network.ready()
  if (opts.suspended) await network.suspend()
  const db = new Database({
    store,
    identity,
    network,
    spec,
    key: opts.key,
    keyPair: opts.keyPair,
    encryptionKey: opts.encryptionKey || Identity.randomBytes(32)
  })
  await db.ready()
  const close = async () => {
    await db.close().catch(() => {})
    await network.close().catch(() => {})
  }
  t.teardown(close, { order: 5 })
  return { db, network, identity, close }
}

async function readOffline(t, testnet, writer, row) {
  const { key, encryptionKey } = writer.db
  const { mirrors } = writer.network
  const { data: stored } = await writer.db.get('messages', row.id)
  t.is(stored.text, row.text, 'the writer kept the original message')
  await waitForMirrored(writer.db)
  await writer.close()
  const { db } = await peer(t, testnet, { key, encryptionKey, mirrors })
  const synced = await waitFor(async () => {
    await db.bee.update()
    return (await db.get('messages', row.id)).data
  })
  t.alike(synced, stored, 'the entire row survives with only the mirror online')
}

test('mirrors: a joiner syncs from the mirror with the writer offline', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await peer(t, testnet, { mirrors: [await makeMirror(t, testnet)] })
  await a.db.bootstrap({ name: 'a' })
  const { data } = await a.db.put('messages', { text: 'through the mirror' })
  await readOffline(t, testnet, a, data)
})

test('mirrors: the writer first reaches the mirror after bootstrap', async (t) => {
  const testnet = await makeTestnet(t)
  const mirrors = [await makeMirror(t, testnet)]
  const a = await peer(t, testnet, { mirrors, suspended: true })
  await a.db.bootstrap({ name: 'a' })
  const { data } = await a.db.put('messages', { text: 'late mirror' })
  await a.network.resume()
  await readOffline(t, testnet, a, data)
})

test('mirrors: a second device seeds a fresh mirror after reopening the room', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await peer(t, testnet)
  await a.db.bootstrap({ name: 'a' })
  const { identity, key, encryptionKey } = a.db
  const b = await peer(t, testnet, { identity, key, encryptionKey })
  await b.db.bootstrap({ recovering: true })
  const { data } = await b.db.put('messages', { text: 'from the second device' })
  const { store, keyPair } = b.db
  await a.close()
  await b.close()

  const mirrors = [await makeMirror(t, testnet)]
  const back = await peer(t, testnet, { store, identity, key, keyPair, encryptionKey, mirrors })
  await readOffline(t, testnet, back, data)
})

test('mirrors: an Autobee and its views use the same two mirrors without reordering the list', async (t) => {
  const testnet = await makeTestnet(t)
  const mirrors = await Promise.all([1, 2, 3].map(() => makeMirror(t, testnet)))
  const before = mirrors.map((key) => b4a.toHex(key))
  const { network, db } = await peer(t, testnet, { mirrors })
  await db.bootstrap({ name: 'a' })
  await db.put('messages', { text: 'kept' })
  await waitForMirrored(db)

  const peering = network.peering()
  const picked = network.mirrorsFor(db.key).map((key) => b4a.toHex(key))
  t.is(peering.stats.addAutobee, 2, 'both mirrors track the Autobee')
  t.is(peering.stats.addCore, 0, 'the room needs no separate writer or view registrations')
  t.alike([...peering.blindPeers.keys()].sort(), picked.sort(), 'the views use no other mirror')
  t.alike(
    network.mirrors.map((key) => b4a.toHex(key)),
    before,
    'configuration stays in order'
  )
  await db.close()
  t.is(peering.bees.size, 0, 'closing the room releases its tracker')
})

test('mirrors: absent option leaves blind peering off', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await peer(t, testnet)
  t.is(a.network._blindPeering, null, 'no mirrors → no BlindPeering constructed')
  await a.db.bootstrap({ name: 'a' })
  const { data: row } = await a.db.put('messages', { text: 'local only' })
  t.is((await a.db.get('messages', row.id)).data.text, 'local only', 'unchanged behavior')
})

test('mirrors: string keys decode, suspend/resume cycles cleanly', async (t) => {
  const testnet = await makeTestnet(t)
  const mirror = await makeMirror(t, testnet)
  const z32 = (await import('hypercore-id-encoding')).encode(mirror)

  const a = await peer(t, testnet, { mirrors: [z32] })
  t.ok(a.network._blindPeering, 'z32 mirror key accepted')
  await a.db.bootstrap({ name: 'a' })
  await waitForMirrored(a.db)
  await a.network.suspend()
  await a.network.resume()
  const { data } = await a.db.put('messages', { text: 'after resume' })
  await readOffline(t, testnet, a, data)
})
