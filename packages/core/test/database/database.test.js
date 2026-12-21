import process from 'process'
import b4a from 'b4a'
import z32 from 'z32'
import c from 'compact-encoding'
import { Readable } from 'streamx'

import { plan } from '../../src/database/rows.js'
import { Database } from '../../src/database/index.js'
import { Identity } from '../../src/identity/index.js'
import { Network } from '../../src/network/index.js'
import hid from 'hypercore-id-encoding'
import Hypercore from 'hypercore'
import Autobee from 'autobee'
import { genId } from '../../src/lib/ids.js'
import { admission, searchHit } from '../../src/lib/utils.js'
import { wrap, unwrap } from '../../src/database/envelope.js'
import { encodeId } from '../../src/blobs/codec.js'
import {
  test,
  makeTestnet,
  makeStore,
  randomTopic,
  observe,
  waitForConnection,
  waitFor,
  within,
  collect,
  replay,
  makePeer,
  makeBlindPeer,
  waitForMirrored,
  admit,
  withRole,
  pair,
  lifecycle
} from '../helpers/index.js'
import { spec } from '../fixtures/spec/index.js'
import { spec as next } from '../fixtures/spec/next/index.js'

test.configure({ timeout: 60000 })

// ─── helpers ──────────────────────────────────────────────────────────────

async function makeDb(t, opts = {}) {
  const { store } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const identity = opts.identity || new Identity()
  await identity.ready()
  const db = new Database({
    store,
    identity,
    spec,
    encryptionKey: Identity.randomBytes(32),
    ...opts
  })
  await db.ready()
  t.teardown(() => db.close().catch(() => {}), { order: 5 })
  return { db, store, identity }
}

async function bootstrapped(t, opts = {}) {
  const { db, store, identity } = await makeDb(t, opts)
  await db.bootstrap({ name: 'first', isMobile: false })
  return { db, store, identity }
}

// ─── construction validation ──────────────────────────────────────────────

test('constructor: rejects missing store', async (t) => {
  t.exception.all(() => new Database({ identity: {}, spec }), /store is required/)
})

test('constructor: refuses a store its network does not replicate', async (t) => {
  const { store } = await makeStore(t)
  const { store: other } = await makeStore(t)
  const network = new Network({ store })
  const identity = new Identity()
  await identity.ready()
  const opts = { identity, network, spec, encryptionKey: Identity.randomBytes(32) }
  t.exception.all(() => new Database({ store: other, ...opts }), /INVALID/)
  t.ok(new Database({ store: store.namespace('x'), ...opts }), 'a session of its store is fine')
})

test('constructor: rejects missing identity', async (t) => {
  const { store } = await makeStore(t)
  t.exception.all(() => new Database({ store, spec }), /identity is required/)
})

test('constructor: rejects missing spec', async (t) => {
  const { store } = await makeStore(t)
  const identity = new Identity()
  await identity.ready()
  t.exception.all(() => new Database({ store, identity }), /spec/)
})

test('constructor: rejects spec without dispatch', async (t) => {
  const { store } = await makeStore(t)
  const identity = new Identity()
  await identity.ready()
  t.exception.all(
    () => new Database({ store, identity, spec: { database: spec.database } }),
    /spec/
  )
})

test('constructor: rejects a missing encryption key, the identity never stands in', async (t) => {
  const { store } = await makeStore(t)
  const identity = new Identity()
  await identity.ready()
  t.exception.all(() => new Database({ store, identity, spec }), /encryptionKey is required/)
})

test('constructor: refuses the device keypair as the writer', async (t) => {
  const { store } = await makeStore(t)
  const identity = new Identity()
  await identity.ready()
  const keyPair = identity.device
  t.exception.all(
    () => new Database({ store, identity, spec, keyPair, encryptionKey: Identity.randomBytes(32) }),
    /never a writer/
  )
})

test('constructor: mints a device keypair of its own by default', async (t) => {
  const { db, identity } = await makeDb(t)
  t.absent(b4a.equals(db.keyPair.publicKey, identity.publicKey), 'never the identity keypair')
})

// ─── lifecycle ────────────────────────────────────────────────────────────

test(`lifecycle: new Database({ … }), ready opens it and close closes it, each once`, async (t) => {
  const { store } = await makeStore(t)
  const encryptionKey = Identity.randomBytes(32)
  await lifecycle(t, new Database({ store, identity: new Identity(), spec, encryptionKey }))
})

test('lifecycle: its bee, key and discovery key are there while it is open', async (t) => {
  const { store } = await makeStore(t)
  const identity = new Identity()
  await identity.ready()
  const db = new Database({ store, identity, spec, encryptionKey: Identity.randomBytes(32) })
  await db.ready()
  t.is(db.opened, true)
  t.ok(db.bee)
  t.ok(db.key)
  t.ok(db.discoveryKey)
  await db.close()
  t.is(db.closed, true)
  t.is(db.bee, null)
})

test('lifecycle: ready readies the identity it is given', async (t) => {
  const { store } = await makeStore(t)
  const identity = new Identity()
  const db = new Database({ store, identity, spec, encryptionKey: Identity.randomBytes(32) })
  t.teardown(() => db.close())
  await db.ready()
  t.is(identity.opened, true)
  await db.bootstrap({ name: 'first' })
  t.is((await db.get('members', identity.id)).data.role, 'owner')
})

test('close: a database leaves no store session open', async (t) => {
  const { store } = await makeStore(t)
  const before = store.corestores.size
  const db = new Database({
    store,
    identity: new Identity(),
    spec,
    encryptionKey: Identity.randomBytes(32)
  })
  await db.ready()
  await db.bootstrap({ name: 'a' })
  await db.close()
  t.is(store.corestores.size, before, 'every session it opened is closed')
})

// the wakeup protocol is shared by every open database; closing one must not
// tear it down for the others
test('close: one database does not destroy the network-shared wakeup', async (t) => {
  const testnet = await makeTestnet(t)
  const { store } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const network = new Network({ bootstrap: testnet.bootstrap, store })
  await network.ready()
  t.teardown(() => network.close().catch(() => {}), { order: 9 })

  const identity = new Identity()
  await identity.ready()
  const mk = async (namespace) => {
    const db = new Database({
      store,
      identity,
      network,
      spec,
      namespace,
      encryptionKey: Identity.randomBytes(32)
    })
    await db.ready()
    return db
  }
  const a = await mk('a')
  const b = await mk('b')
  t.teardown(() => b.close().catch(() => {}), { order: 5 })
  await b.bootstrap({ name: 'b' })

  await a.close()
  t.is(b.bee._wakeup._session.destroyed, false, "sibling's wakeup session survived the close")
  const { data: row } = await b.put('messages', { text: 'still alive' })
  t.is((await b.get('messages', row.id)).data.text, 'still alive', 'sibling database unaffected')
})

// corestore replication is store-wide: one replicate call per connection,
// however many databases share the store
test('replicate: N databases on one store replicate it once per connection', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const { store } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const network = new Network({ bootstrap: testnet.bootstrap, store })
  await network.ready()
  t.teardown(() => network.close().catch(() => {}), { order: 9 })

  const identity = new Identity()
  await identity.ready()
  const mkDb = async (ns) => {
    const db = new Database({
      store,
      identity,
      network,
      spec,
      namespace: ns,
      keyPair: Identity.randomKeyPair(),
      encryptionKey: Identity.randomBytes(32)
    })
    await db.ready()
    t.teardown(() => db.close().catch(() => {}), { order: 5 })
    return db
  }
  await mkDb('a')
  await mkDb('b')

  const peer = new Network({ bootstrap: testnet.bootstrap, store: (await makeStore(t)).store })
  await peer.ready()
  t.teardown(() => peer.close().catch(() => {}), { order: 9 })
  await network.join(topic).flush()
  await peer.join(topic).flush()
  await waitForConnection(network)
  await waitForConnection(peer)

  t.is(store.streamTracker.records.length, 1, 'one stream record despite two bees')
})

test('close: a write that waited its turn rejects CLOSED to its caller, and to nobody else', async (t) => {
  const testnet = await makeTestnet(t)
  const { db } = await bootstrapped(t)
  const unheld = []
  const onunheld = (err) => unheld.push(err)
  process.on('unhandledRejection', onunheld)
  t.teardown(() => process.off('unhandledRejection', onunheld))

  const told = Promise.allSettled([
    db.set('messages', { id: 'm1', text: 'one' }),
    db.set('messages', { id: 'm2', text: 'two' })
  ])
  const closing = db.close()
  // Bare reports a rejection nobody holds yet as uncaught when a stream is destroyed before its handler is attached
  const [node] = testnet.nodes
  for (let i = 0; i < 32; i++) {
    node.createRawStream().destroy()
    await null
  }
  const codes = (await told).map((write) => write.reason?.code)
  t.alike(codes, ['CLOSED', 'CLOSED'], 'each caller is told')
  await closing
  t.alike(unheld, [], 'and no rejection is left for the runtime to report')
})

// a database whose only device is gone: its key and identity, and nobody to replicate it from
async function abandoned(t, testnet) {
  const { db: gone, identity, network } = await makePeer(t, testnet)
  await gone.bootstrap({ name: 'gone' })
  const { key, encryptionKey } = gone
  await gone.close()
  // its store still serves the closed database's cores while the network is up
  await network.close()
  return makePeer(t, testnet, { identity, key, encryptionKey })
}

test('bootstrap recovering: times out instead of hanging when no peer replicates', async (t) => {
  const testnet = await makeTestnet(t)
  const { db } = await abandoned(t, testnet)
  const before = db.listenerCount('update')
  await t.exception(db.bootstrap({ recovering: true, timeout: 200 }), /timed out/)
  t.is(db.listenerCount('update'), before, 'update listener removed — no leak')
})

// The autobee contract: a writable core has exactly one author, ever — resuming
// a replicated core silently drops appends. Recovery therefore never appends on
// the backfilled genesis core: it swaps to a fresh device core first and
// self-admits via an optimistic master-signed add-writer. Pinned here in its
// hardest shape: the only surviving peer is a passive reader (a mirror), every
// writer is dead, and the recovered history must stay canonical.
test('bootstrap recovering: fresh core recovers from a passive reader after every writer died', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })
  await a.db.put('messages', { text: 'pre-disaster' })

  // passive reader (mirror stand-in): unrelated identity, never a writer
  const reader = new Identity()
  await reader.ready()
  const o = await makePeer(t, testnet, {
    identity: reader,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await waitForConnection(a.network)
  await waitForConnection(o.network)
  await waitFor(async () => {
    const { data } = await o.db.get('messages')
    return data.length === 1 || null
  })

  // disaster: the only writer dies — its data survives only on the reader
  await a.db.close()
  await a.network.close()

  const b = await makePeer(t, testnet, {
    identity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await b.db.bootstrap({ name: 'b', recovering: true })
  t.ok(b.db.bee.writable, 'recovered device is writable with zero live writers')
  t.absent(
    b4a.equals(b.db.writerKey, b.db.bee.key),
    'local writer is a fresh device core, not the genesis core'
  )

  const { data: rows } = await b.db.get('messages')
  t.is(rows.length, 1, 'recovered the pre-disaster data')
  await b.db.put('messages', { text: 'post-recovery' })

  const seen = await waitFor(async () => {
    const { data } = await o.db.get('messages')
    return data.length === 2 ? data : null
  })
  t.is(seen.length, 2, "the reader accepts the recovered device's history as canonical")
})

test('escape hatches expose underlying bee', async (t) => {
  const { db } = await makeDb(t)
  t.ok(db.bee)
  t.ok(b4a.isBuffer(db.key))
  t.ok(b4a.isBuffer(db.discoveryKey))
  t.is(typeof db.writable, 'boolean')
  t.is(typeof db.length, 'number')
})

// ─── operator surface: collection ─────────────────────────────────────────

test('put on collection: stamps id, createdAt, updatedAt', async (t) => {
  const { db } = await bootstrapped(t)
  const { data } = await db.put('messages', { text: 'hi' })
  t.is(typeof data.id, 'string')
  t.is(typeof data.createdAt, 'number')
  t.is(typeof data.updatedAt, 'number')
  t.is(data.text, 'hi')
})

test('put → get round-trip by id', async (t) => {
  const { db } = await bootstrapped(t)
  const { data: row } = await db.put('messages', { text: 'hello' })
  const { data: got } = await db.get('messages', row.id)
  t.is(got.id, row.id)
  t.is(got.text, 'hello')
})

test('put respects given id', async (t) => {
  const { db } = await bootstrapped(t)
  const { data } = await db.put('messages', { id: 'fixed', text: 'x' })
  t.is(data.id, 'fixed')
})

// a row decoded off the RPC wire carries zero timestamps
test('put: timestamps are the database’s, createdAt survives a put over the id', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { id: 'm', text: 'a', createdAt: 0, updatedAt: 0 })
  const { data: first } = await db.get('messages', 'm')
  t.ok(first.createdAt > 0, 'a zero createdAt is not stored')
  t.ok(first.updatedAt > 0, 'nor a zero updatedAt')

  const { data: returned } = await db.put('messages', {
    id: 'm',
    text: 'b',
    createdAt: 1,
    updatedAt: 1
  })
  const { data: second } = await db.get('messages', 'm')
  t.is(second.createdAt, first.createdAt, 'createdAt is when the id was first written')
  t.ok(second.updatedAt >= first.updatedAt, 'updatedAt is now, not what the caller passed')
  t.is(returned.createdAt, second.createdAt, 'the call returns what was stored')
})

test('get on missing id returns null', async (t) => {
  const { db } = await bootstrapped(t)
  const { data } = await db.get('messages', 'missing')
  t.is(data, null)
})

test('get on collection returns paginated results', async (t) => {
  const { db } = await bootstrapped(t)
  for (let i = 0; i < 5; i++) {
    await db.put('messages', { id: `id-${i}`, text: `t${i}` })
  }
  const r = await db.get('messages', {})
  t.is(r.size, 5)
  t.is(r.total, 5)
  t.is(r.data.length, 5)
})

test('get with limit query', async (t) => {
  const { db } = await bootstrapped(t)
  for (let i = 0; i < 5; i++) {
    await db.put('messages', { id: `id-${i}`, text: `t${i}` })
  }
  const r = await db.get('messages', { limit: 2 })
  t.is(r.size, 2)
  t.is(r.total, null, 'limited read skips the count (T2.1 lazy total)')
  t.is((await db.get('messages', { limit: 2, total: true })).total, 5, 'total: true pays for it')
})

test('get returns a collection in index (insertion) order', async (t) => {
  const { db } = await bootstrapped(t)
  const texts = ['a', 'b', 'c', 'd', 'e']
  for (const text of texts) await db.put('messages', { text })
  const { data } = await db.get('messages')
  t.alike(
    data.map((m) => m.text),
    texts,
    'rows come back in insertion order, not random id order'
  )
  const ascending = data.every((m, i) => i === 0 || m.index > data[i - 1].index)
  t.ok(ascending, 'sorted by ascending index')
})

test('set on collection: upsert by id', async (t) => {
  const { db } = await bootstrapped(t)
  const first = await db.set('messages', { id: 'm1', text: 'one' })
  t.is(first.data.id, 'm1')
  t.is(first.data.text, 'one')
  const created = first.data.createdAt
  await new Promise((r) => setTimeout(r, 5))
  const second = await db.set('messages', { id: 'm1', text: 'two' })
  t.is(second.data.text, 'two')
  t.is(second.data.createdAt, created)
  t.ok(second.data.updatedAt >= created)
})

test('set on collection: { upsert: false } is update-only', async (t) => {
  const { db } = await bootstrapped(t)
  const miss = await db.set('messages', { id: 'ghost', text: 'nope' }, { upsert: false })
  t.is(miss, null, 'returns null on a missing row')
  t.is((await db.get('messages', 'ghost')).data, null, 'did not create the row')

  const { data: row } = await db.put('messages', { text: 'one' })
  await db.set('messages', { id: row.id, text: 'two' }, { upsert: false })
  t.is((await db.get('messages', row.id)).data.text, 'two', 'updated the existing row')
})

test('set-<verb> dispatch does not resurrect a missing or deleted row', async (t) => {
  const { db } = await bootstrapped(t)
  // db.call bypasses set()'s local short-circuit and hits the dispatch update() guard
  await db.call('set-messages', { id: 'ghost', text: 'nope' })
  t.is((await db.get('messages', 'ghost')).data, null, 'dispatch guard suppressed a missing-id set')

  const { data: row } = await db.put('messages', { text: 'one' })
  await db.del('messages', row.id)
  await db.call('set-messages', { id: row.id, text: 'revived' })
  t.is(
    (await db.get('messages', row.id)).data,
    null,
    'a deleted row stays deleted under a replayed set'
  )
})

test('set-member is a no-op on a missing id (resurrection guard)', async (t) => {
  const { db } = await bootstrapped(t)
  await db.call('set-member', {
    id: 'no-such-member',
    key: db.writerKey,
    role: 'owner',
    name: 'ghost',
    createdAt: Date.now(),
    updatedAt: Date.now()
  })
  t.is((await db.get('members', 'no-such-member')).data, null, 'set-member did not create a member')
})

test('del removes a row from collection', async (t) => {
  const { db } = await bootstrapped(t)
  const { data: row } = await db.put('messages', { text: 'gone' })
  await db.del('messages', row.id)
  const { data } = await db.get('messages', row.id)
  t.is(data, null)
})

test("set: concurrent sets on a single keep each other's fields", async (t) => {
  const { db } = await bootstrapped(t)
  const avatar = b4a.from('img')
  await Promise.all([db.set('profile', { name: 'a' }), db.set('profile', { avatar })])
  const { data } = await db.get('profile')
  t.is(data.name, 'a', 'first field kept')
  t.ok(b4a.equals(data.avatar, avatar), 'second field kept')
})

test('watch and changes streams detach their update listener on destroy', async (t) => {
  const { db } = await bootstrapped(t)
  const base = db.listenerCount('update')
  const streams = [db.watch('messages'), db.changes('messages'), db.watch('messages', { limit: 1 })]
  t.is(db.listenerCount('update'), base + 3, 'one listener per stream')
  for (const s of streams) s.destroy()
  await Promise.all(streams.map((s) => new Promise((r) => s.once('close', r))))
  t.is(db.listenerCount('update'), base, 'all detached')
})

test('total counts the rows', async (t) => {
  const { db } = await bootstrapped(t)
  t.is((await db.get('messages')).total, 0)
  await db.put('messages', { text: 'a' })
  await db.put('messages', { text: 'b' })
  t.is((await db.get('messages')).total, 2)
})

test('total follows the range', async (t) => {
  const { db } = await bootstrapped(t)
  for (let i = 0; i < 5; i++) await db.put('messages', { id: `id-${i}`, text: `t${i}` })
  t.is((await db.get('messages')).total, 5, 'no query → total')
  t.is((await db.get('messages', { gt: 'id-1' })).total, 3, 'gt filters the total')
  t.is((await db.get('messages', { lt: 'id-2' })).total, 2, 'lt filters the total')
  t.is((await db.get('messages', { limit: 2 })).total, null, 'a full page skips the count')
})

test('tx: concurrent transactions are isolated — a failing one does not drop the other', async (t) => {
  const { db } = await bootstrapped(t)
  const [a, b] = await Promise.allSettled([
    db.tx(async (tx) => {
      await tx.put('messages', { id: 'fail-row', text: 'x' })
      throw new Error('boom')
    }),
    db.tx(async (tx) => {
      await tx.put('messages', { id: 'ok-row', text: 'keep' })
    })
  ])
  t.is(a.status, 'rejected', 'failing tx rejected')
  t.is(b.status, 'fulfilled', 'other tx resolved')
  t.is((await db.get('messages', 'ok-row')).data?.text, 'keep', "the other tx's write survived")
  t.is((await db.get('messages', 'fail-row')).data, null, 'failed tx rolled back')
})

test('del on a single wipes the row (Storage parity, honors the doc)', async (t) => {
  const { db } = await bootstrapped(t)
  await db.set('profile', { name: 'jb' })
  t.is((await db.get('profile')).data.name, 'jb', 'profile set')
  await db.del('profile')
  t.is((await db.get('profile')).data, null, 'profile wiped after del — no NONEXISTENT_ROUTE')
})

// "latest N" must not scan the whole collection — it reads off the
// implicit order index, and total goes lazy on limited reads.
test('get: reverse/limit reads push down to the order index (bounded read)', async (t) => {
  const { db } = await bootstrapped(t)
  for (let i = 0; i < 5; i++) await db.put('messages', { text: `m${i}` })

  const query = { reverse: true, limit: 2 }
  const r = await db.get('messages', query)
  t.alike(
    r.data.map((m) => m.text),
    ['m4', 'm3'],
    'latest first, index order'
  )
  t.is(r.total, null, 'full page → total skipped')
  const { path, range } = plan(db.ref('messages'), query)
  t.ok(path.endsWith('/messages-index'), 'served from the order index, no collection scan')
  t.alike(range, { reverse: true, limit: 2 }, 'reverse and limit reach hyperdb')

  const partial = await db.get('messages', { reverse: true, limit: 10 })
  t.is(partial.total, 5, 'non-full page → set exhausted, total free')

  const forced = await db.get('messages', { reverse: true, limit: 2, total: true })
  t.is(forced.total, 5, 'total: true forces the full count')

  const plain = await db.get('messages')
  t.is(plain.total, 5, 'unlimited read keeps an exact total')
  t.alike(
    plain.data.map((m) => m.text),
    ['m0', 'm1', 'm2', 'm3', 'm4'],
    'default order unchanged'
  )
})

test('get: an unlimited read returns the order index rows, in its order', async (t) => {
  const { db } = await bootstrapped(t)
  for (const id of ['c', 'a', 'e', 'b', 'd']) await db.put('messages', { id, text: id })
  await db.put('messages', { id: 'a', text: 'again' })
  await db.set('messages', { id: 'e', text: 'merged' })
  const col = db.col(db.ref('messages'))
  for (const reverse of [false, true]) {
    const indexed = await db.view.find(`${col}-index`, { reverse }).toArray()
    const { data, total, size } = await db.get('messages', reverse ? { reverse } : undefined)
    t.alike(data, indexed, `same rows, same order${reverse ? ', reversed' : ''}`)
    t.is(total, 5)
    t.is(size, 5)
  }
  const { data } = await db.get('messages')
  t.alike(
    data.map((m) => m.id),
    ['c', 'a', 'e', 'b', 'd'],
    'an overwrite keeps its place'
  )
  await db.del('messages', 'b')
  const indexed = await db.view.find(`${col}-index`).toArray()
  const page = await db.get('messages', { limit: 1, total: true })
  t.is(page.total, indexed.length, 'a page counts the rows the index holds')
  for (const query of [{ reverse: 1 }, { reverse: 1, limit: 9 }]) {
    t.alike(
      (await db.get('messages', query)).data,
      indexed,
      'a reverse that is not true is ignored'
    )
  }
})

test('get: a fields that is not a list is refused on a full list as on a page', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { text: 'a' })
  for (const query of [{ fields: 'text' }, { fields: 'text', limit: 3 }]) {
    const err = await db.get('messages', query).catch((e) => e)
    t.is(err.code, 'INVALID', JSON.stringify(query))
  }
})

// ─── field validation ───────────────────────────────────────────────────────

test('put: rejects an undeclared field instead of silently dropping it', async (t) => {
  const { db } = await bootstrapped(t)
  await t.exception(
    db.put('messages', { text: 'hi', bogus: 'x' }),
    /unknown field 'bogus'/,
    'fails loud — the result would otherwise lie about a dropped field'
  )
})

test('put and set: a missing required field throws INVALID naming it', async (t) => {
  const { db } = await bootstrapped(t)
  for (const write of [db.put('tasks', { done: true }), db.set('tasks', { done: true })]) {
    const err = await write.catch((e) => e)
    t.is(err.code, 'INVALID')
    t.ok(/'title' is required on 'tasks'/.test(err.message), err.message)
  }
  const { data } = await db.put('tasks', { title: 'a' })
  const { data: merged } = await db.set('tasks', { id: data.id, done: true })
  t.is(merged.title, 'a', 'a set that leaves it out keeps the stored one')
})

test('set: rejects an undeclared field on a single', async (t) => {
  const { db } = await bootstrapped(t)
  await t.exception(db.set('profile', { name: 'jb', nope: 1 }), /unknown field 'nope'/)
})

test('put: accepts declared + system fields', async (t) => {
  const { db } = await bootstrapped(t)
  const { data } = await db.put('messages', { id: 'm1', text: 'hi', attachment: b4a.from('a') })
  t.is(data.text, 'hi', 'declared user fields + system id accepted')
  t.is(data.id, 'm1')
})

// ─── actions ─────────────────────────────────────────────────────────

async function teamDb(t, after = {}) {
  const { store } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const identity = new Identity()
  await identity.ready()
  const db = new Database({
    store,
    identity,
    spec: spec.handles.team,
    encryptionKey: Identity.randomBytes(32)
  })
  for (const [name, fn] of Object.entries(after)) db.after(name, fn)
  await db.ready()
  t.teardown(() => db.close().catch(() => {}), { order: 5 })
  await db.bootstrap({ name: 'first', isMobile: false })
  return db
}

test('call: a declared action with no after hook throws (not a silent no-op)', async (t) => {
  const db = await teamDb(t)
  await t.exception(
    db.call('promote', { memberId: 'm', role: 'admin' }),
    /action 'promote' has no after hook/,
    'fails loud instead of writing a dead op'
  )
})

test('call: a declared action with an after hook succeeds', async (t) => {
  const db = await teamDb(t, { promote: async () => {} })
  await db.call('promote', { memberId: 'm', role: 'admin' })
  t.pass('the action call did not throw')
})

test('call: an action hook gets the ctx and writes through it', async (t) => {
  const db = await teamDb(t, {
    promote: async ({ row, memberId, role, get, put }) => {
      const { data: before } = await get('notes', { text: row.memberId })
      await put('notes', { text: `${row.memberId}:${row.role}:${before.length}:${role}` })
      await put('notes', { text: 'second' })
      t.ok(memberId, 'ctx carries the signer')
    }
  })
  await db.call('promote', { memberId: 'm', role: 'admin' })
  const { data } = await db.get('notes')
  t.alike(
    data.map((n) => n.text),
    ['m:admin:0:owner', 'second'],
    'the hook read and wrote the room through ctx'
  )
  t.ok(
    data.every((n) => n.id.length > 0),
    'hook writes get ids'
  )
  t.not(data[0].id, data[1].id, 'two writes in one op get distinct ids')
  t.alike(
    data.map((n) => n.index),
    [1, 2],
    'hook writes take the collection index in write order'
  )
})

test('call: rows an action hook writes get the same ids on every peer', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const after = {
    promote: async ({ row, put }) => put('notes', { text: `promoted ${row.memberId}` })
  }
  const a = await makePeer(t, testnet, { topic, spec: spec.handles.team, after })
  await a.db.bootstrap({ name: 'a' })
  const b = await makePeer(t, testnet, {
    identity: new Identity(),
    topic,
    spec: spec.handles.team,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey,
    after
  })
  await waitForConnection(a.network)
  await waitForConnection(b.network)
  await a.db.call('promote', { memberId: 'm', role: 'admin' })
  await a.db.call('promote', { memberId: 'm', role: 'admin' })
  const onA = (await a.db.get('notes')).data
  const onB = await waitFor(async () => {
    const { data } = await b.db.get('notes')
    return data.length === onA.length ? data : null
  })
  t.is(onA.length, 2)
  t.alike(onB, onA, 'identical rows, ids included, derived independently on B')
})

test('call: the same action called twice derives two rows', async (t) => {
  const db = await teamDb(t, {
    promote: ({ row, put }) => put('notes', { text: `promoted ${row.memberId}` })
  })
  await db.call('promote', { memberId: 'm', role: 'admin' })
  await db.call('promote', { memberId: 'm', role: 'admin' })
  const { data } = await db.get('notes')
  t.is(data.length, 2, 'a repeat mints a new id')
})

test('call: rows an action derives carry the time of its op', async (t) => {
  const db = await teamDb(t, { promote: ({ row, put }) => put('notes', { text: row.memberId }) })
  const before = Date.now()
  await db.call('promote', { memberId: 'm', role: 'admin' })
  const { data } = await db.get('notes')
  t.ok(data[0].createdAt >= before && data[0].createdAt <= Date.now(), 'created at the op')
  t.is(data[0].updatedAt, data[0].createdAt)
})

test('after("del"): a derived row carries the time of the delete, not of the deleted row', async (t) => {
  const db = await teamDb(t, {
    del: ({ name, id, put }) => (name === 'notes' ? put('messages', { text: id }) : undefined)
  })
  await db.write([['add-notes', { id: 'old', text: 'x', createdAt: 1, updatedAt: 1 }]])
  const before = Date.now()
  await db.del('notes', 'old')
  const { data } = await db.get('messages')
  t.ok(data[0].createdAt >= before, 'stamped at the delete')
})

test('call: an action hook cannot raise its caller’s role, ctx writes run the rank rules', async (t) => {
  const { db, identity } = await withRole(t, 'member', {
    spec: spec.handles.team,
    after: { promote: ({ row, set }) => set('members', { id: row.memberId, role: row.role }) }
  })
  const err = await db.call('promote', { memberId: identity.id, role: 'admin' }).catch((e) => e)
  t.is(err?.code, 'REFUSED', 'refused as a direct set of the role would be')
  t.is((await db.get('members', identity.id)).data.role, 'member', 'the role did not land')
})

test('add-writer: a device seats only itself, one appended for another core is ignored', async (t) => {
  const { db, store } = await bootstrapped(t)
  const stranger = Identity.randomKeyPair()
  const core = Hypercore.key({
    version: store.manifestVersion,
    signers: [{ publicKey: stranger.publicKey }]
  })
  await db.call('add-writer', db._admission(core))
  t.absent((await db.get('devices', hid.encode(core))).data, 'no row for a core the signer is not')
})

test('call: an action hook that throws refuses the action', async (t) => {
  const db = await teamDb(t, {
    promote: async ({ row }) => {
      if (row.role === 'god') throw new Error('no such rank')
    }
  })
  await t.exception(db.call('promote', { memberId: 'm', role: 'god' }), /REFUSED/)
  await db.call('promote', { memberId: 'm', role: 'admin' })
  t.pass('a passing hook still applies')
})

test('call: an operator called inside an action hook throws INVALID', async (t) => {
  let err = null
  const db = await teamDb(t, {
    promote: async () => {
      try {
        await db.put('notes', { text: 'x' })
      } catch (e) {
        err = e
      }
    }
  })
  await db.call('promote', { memberId: 'm', role: 'admin' })
  t.is(err?.code, 'INVALID', 'cero operators are off limits inside a hook')
})

test('apply event: fires per applied op with op/name/row/writerKey, and unsubscribes', async (t) => {
  const { db } = await bootstrapped(t)
  const seen = []
  const push = (e) => seen.push(e)
  db.on('apply', push)
  const off = () => db.off('apply', push)
  await db.put('messages', { text: 'a' })
  await db.put('messages', { text: 'b' })
  t.ok(seen.length >= 2, 'fired for each applied op')
  const e = seen.find((x) => x.name === 'messages' && x.row?.text === 'a')
  t.ok(e, 'carries the ref name + decoded row')
  t.is(e.op, 'add', 'op is the dispatch verb prefix')
  t.ok(e.writerKey, 'carries the writerKey (works for local + replicated)')
  const next = seen.find((x) => x.name === 'messages' && x.row?.text === 'b')
  t.is(next.length, e.length + 1, "carries the writer's length at the op")
  t.is(typeof e.seq, 'number', 'carries a monotonic seq')
  off()
  const n = seen.length
  await db.put('messages', { text: 'c' })
  t.is(seen.length, n, 'no fire after unsubscribe')
})

test('apply event: zero cost when nobody listens', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { text: 'x' }) // apply runs the gated path with no subscriber
  t.is((await db.get('messages')).data.length, 1, 'op still applied normally')
})

// Remote case: apply processes the MERGED log, so 'apply' fires for a peer's ops
// too, carrying that peer's writerKey. Same shape as the passing A → B replication
// tests above (shared identity, recovering peer, waitUntil on B).
test('apply event: fires for REMOTE ops with the remote writerKey (two-peer)', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })
  const b = await makePeer(t, testnet, {
    identity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await b.db.bootstrap({ recovering: true })
  await waitForConnection(a.network)
  await waitForConnection(b.network)

  const seen = []
  b.db.on('apply', (e) => seen.push(e))
  await a.db.put('messages', { text: 'from-a' })

  const e = await waitFor(
    () => seen.find((x) => x.name === 'messages' && x.row?.text === 'from-a') || null
  )
  t.ok(e, "B observed A's op via apply on the merged log")
  t.ok(b4a.equals(e.writerKey, a.db.writerKey), "event carries A's writerKey, not B's")
})

test('apply: a refused op is not announced', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'owner' })
  const b = await makePeer(t, testnet, { topic, key: a.db.key, encryptionKey: a.db.encryptionKey })
  await waitForConnection(a.network)
  await waitForConnection(b.network)
  await admit(a.db, b.db, 'reader')

  const seen = []
  const updates = []
  a.db.on('apply', (e) => seen.push(e))
  a.db.on('update', (touched) => updates.push(touched))
  const { wrap } = await import('../../src/database/envelope.js')
  const id = genId()
  const op = spec.dispatch.encode('@cero/add-messages', { id, text: 'forged by a reader' })
  await b.db.bee.append(wrap(a.db.version, op), { optimistic: true })
  await waitFor(() => a.errors.some((e) => e.code === 'REFUSED'))

  t.absent((await a.db.get('messages', id)).data, 'the row was refused')
  t.absent(
    seen.find((e) => e.row?.id === id),
    'no apply event for it'
  )
  await a.db.put('messages', { text: 'by the owner' })
  t.alike(
    updates.map((touched) => [...touched]),
    [['messages']],
    'no watcher ticks for it: only the write that landed does'
  )
})

test('apply: a batch a refused op discards is not announced, any of it', async (t) => {
  const errors = []
  const { db } = await bootstrapped(t, { onerror: (err) => errors.push(err) })
  const seen = []
  db.on('apply', (e) => seen.push(e))
  const { wrap } = await import('../../src/database/envelope.js')
  const id = genId()
  const put = spec.dispatch.encode('@cero/add-messages', { id, text: 'in the batch' })
  const stranger = Identity.randomKeyPair().publicKey
  const member = {
    id: hid.encode(stranger),
    key: stranger,
    role: 'owner',
    createdAt: 1,
    updatedAt: 1
  }
  // past genesis nobody adds a member
  const refused = spec.dispatch.encode('@cero/add-member', member)
  await db.bee.append([wrap(db.version, put), wrap(db.version, refused)])
  await db.bee.update()

  t.ok(
    errors.some((e) => e.code === 'REFUSED'),
    'the batch was refused'
  )
  t.absent((await db.get('messages', id)).data, 'its row did not land')
  t.absent(
    seen.find((e) => e.row?.id === id),
    'no apply event for the op beside the refusal'
  )
})

test('apply: an op skipped for an error is not announced, the next one is', async (t) => {
  const errors = []
  const { db, identity } = await bootstrapped(t, { onerror: (err) => errors.push(err) })
  const seen = []
  db.on('apply', (e) => seen.push(e))
  const { wrap } = await import('../../src/database/envelope.js')
  const { data: me } = await db.get('members', identity.id)
  const op = spec.dispatch.encode('@cero/set-member', { ...me, role: 'emperor' })
  await db.bee.append(wrap(db.version, op))
  const { data: row } = await db.put('messages', { text: 'next' })

  t.ok(
    errors.some((e) => e.code === 'INVALID'),
    'the bad rank was skipped'
  )
  t.absent(
    seen.find((e) => e.name === 'member'),
    'no apply event for it'
  )
  t.ok(
    seen.find((e) => e.row?.id === row.id),
    'the op after it is announced'
  )
})

// two devices deleting one row at once leave the second delete in the log
test('apply: a batch that changes nothing wakes no watcher, and its op is still reported', async (t) => {
  const { db } = await bootstrapped(t)
  const seen = []
  const updates = []
  db.on('apply', (e) => seen.push(e))
  db.on('update', (touched) => updates.push([...touched]))
  const { wrap } = await import('../../src/database/envelope.js')
  const id = genId()
  await db.bee.append(wrap(db.version, spec.dispatch.encode('@cero/del-messages', { id })))
  await db.bee.update()

  t.ok(
    seen.find((e) => e.op === 'del' && e.row?.id === id),
    'the op is reported'
  )
  t.alike(updates, [], 'and nobody is woken for it')
  await db.put('messages', { text: 'real' })
  t.alike(updates, [['messages']], 'the write that changed a row wakes its watchers')
})

// past genesis nobody adds a member
function forgedMember() {
  const key = Identity.randomKeyPair().publicKey
  return { id: hid.encode(key), key, role: 'owner', createdAt: 1, updatedAt: 1 }
}

test('apply: what a hook wrote in a batch a refusal discards wakes no watcher', async (t) => {
  const errors = []
  const { db } = await bootstrapped(t, { onerror: (err) => errors.push(err) })
  db.after('put', (ctx) => ctx.put('records', { id: `a-${ctx.row.id}`, text: ctx.row.text }))
  const updates = []
  db.on('update', (touched) => updates.push([...touched]))
  const { wrap } = await import('../../src/database/envelope.js')
  const put = spec.dispatch.encode('@cero/add-messages', { id: genId(), text: 'in the batch' })
  const refused = spec.dispatch.encode('@cero/add-member', forgedMember())
  await db.bee.append([wrap(db.version, put), wrap(db.version, refused)])
  await db.bee.update()

  t.ok(
    errors.some((e) => e.code === 'REFUSED'),
    'the batch was refused'
  )
  t.alike(updates, [], 'and the row its hook wrote, discarded with it, wakes nobody')
  await db.put('messages', { text: 'lands' })
  t.alike(
    updates.map((touched) => touched.sort()),
    [['messages', 'records']],
    'one that lands wakes the watchers of both'
  )
})

test('apply: a rotation in a batch a refusal discards wakes no watcher', async (t) => {
  const errors = []
  const { db } = await bootstrapped(t, { onerror: (err) => errors.push(err) })
  const updates = []
  db.on('update', (touched) => updates.push([...touched]))
  const { wrap } = await import('../../src/database/envelope.js')
  const { seal, wraps } = await import('../../src/database/encryption.js')
  const { data: devices } = await db.get('devices')
  const entropy = Identity.randomBytes(32)
  const rotation = spec.dispatch.encode('@cero/rotate-key', {
    epoch: 0,
    stamp: 1000,
    wrapped: c.encode(wraps, seal(devices, entropy)),
    createdAt: 1,
    commit: Identity.randomBytes(32)
  })
  const refused = spec.dispatch.encode('@cero/add-member', forgedMember())
  await db.bee.append([wrap(db.version, rotation), wrap(db.version, refused)])
  await db.bee.update()

  t.ok(
    errors.some((e) => e.code === 'REFUSED'),
    'the batch was refused'
  )
  t.is((await db.view.find('@cero/epochs', {}).toArray()).length, 0, 'its epoch did not land')
  t.alike(updates, [], 'and wakes nobody')
})

test('write: what a hook wrote in a write refused before it is appended is not carried into the next update', async (t) => {
  const { db } = await bootstrapped(t)
  const { data: row } = await db.put('messages', { text: 'first' })
  db.after('put', (ctx) => ctx.put('records', { id: `a-${ctx.row.id}`, text: ctx.row.text }))
  const updates = []
  db.on('update', (touched) => updates.push([...touched]))
  const refused = await db
    .write([
      ['add-messages', { id: genId(), text: 'in the batch' }],
      ['add-member', forgedMember()]
    ])
    .catch((e) => e)
  t.is(refused?.code, 'REFUSED', 'the write was refused')

  await db.del('messages', row.id)
  t.alike(updates, [['messages']], 'the next update names only what it changed')
})

test('set on an existing row keeps its index (no reorder)', async (t) => {
  const { db } = await bootstrapped(t)
  for (const id of ['m0', 'm1', 'm2']) await db.put('messages', { id, text: id })
  const before = (await db.get('messages')).data
  const idxM1 = before.find((r) => r.id === 'm1').index
  await db.set('messages', { id: 'm1', text: 'edited' }) // updates the middle row
  const after = (await db.get('messages')).data
  t.alike(
    after.map((r) => r.id),
    ['m0', 'm1', 'm2'],
    'editing a row does not reorder the collection'
  )
  t.is(after.find((r) => r.id === 'm1').text, 'edited', 'value updated')
  t.is(after.find((r) => r.id === 'm1').index, idxM1, 'edited row keeps its original index')
})

test('re-putting a deleted id lands at the end with a fresh index', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { id: 'a', text: 'a1' })
  await db.put('messages', { id: 'b', text: 'b1' })
  await db.del('messages', 'a')
  await db.put('messages', { id: 'a', text: 'a2' })
  const { data } = await db.get('messages')
  t.alike(
    data.map((r) => r.id),
    ['b', 'a'],
    're-put of a deleted id sorts to the end'
  )
  const a = data.find((r) => r.id === 'a')
  const b = data.find((r) => r.id === 'b')
  t.ok(a.index > b.index, 'reinserted row gets a fresh advancing index')
  t.is(a.text, 'a2', 'carries the new payload')
})

test('get range queries: gt / gte / lt / lte', async (t) => {
  const { db } = await bootstrapped(t)
  for (let i = 0; i < 5; i++) await db.put('messages', { id: `id-${i}`, text: `t${i}` })
  const ids = (r) => r.data.map((x) => x.id)
  t.alike(
    ids(await db.get('messages', { gt: 'id-1' })),
    ['id-2', 'id-3', 'id-4'],
    'gt is exclusive'
  )
  t.alike(
    ids(await db.get('messages', { gte: 'id-1' })),
    ['id-1', 'id-2', 'id-3', 'id-4'],
    'gte is inclusive'
  )
  t.alike(
    ids(await db.get('messages', { lt: 'id-3' })),
    ['id-0', 'id-1', 'id-2'],
    'lt is exclusive'
  )
  t.alike(
    ids(await db.get('messages', { lte: 'id-3' })),
    ['id-0', 'id-1', 'id-2', 'id-3'],
    'lte is inclusive'
  )
  t.alike(
    ids(await db.get('messages', { gt: 'id-0', lt: 'id-3' })),
    ['id-1', 'id-2'],
    'bounds compose'
  )
})

test('get range queries: id order, reverse and limit read off the range', async (t) => {
  const { db } = await bootstrapped(t)
  for (const id of ['c', 'a', 'e', 'b', 'd']) await db.put('messages', { id, text: id })
  const ids = (r) => r.data.map((x) => x.id)
  t.alike(
    ids(await db.get('messages', { gt: 'a', limit: 2 })),
    ['b', 'c'],
    'the lowest ids past it'
  )
  t.alike(
    ids(await db.get('messages', { lt: 'e', reverse: true, limit: 2 })),
    ['d', 'c'],
    'reverse walks down from it'
  )
  t.is(plan(db.ref('messages'), { gt: 'a', limit: 2 }).range.limit, 2, 'the read stops at the page')
  t.is(
    (await db.get('messages', { gt: 'a', limit: 2, total: true })).total,
    4,
    'total counts the range'
  )
})

test('get search: case-insensitive substring across string fields', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { id: 'm1', text: 'Hello world' })
  await db.put('messages', { id: 'm2', text: 'help me' })
  await db.put('messages', { id: 'm3', text: 'goodbye' })
  const r = await db.get('messages', { search: 'hel' })
  t.alike(r.data.map((m) => m.id).sort(), ['m1', 'm2'], 'substring match, case-insensitive')
  t.is(r.total, 2, 'total counts the matches')
})

test('get search: skips ids unless fields names them, an id that is a code', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { id: 'abc-1', text: 'x' })
  await db.put('messages', { id: 'abc-2', text: 'y' })
  await db.put('messages', { id: 'zzz-1', text: 'z' })
  const r = await db.get('messages', { search: 'abc' })
  t.alike(r.data, [], 'a generated id is random: no term may hit it by default')
  const byId = await db.get('messages', { search: 'abc', fields: ['id'] })
  t.alike(byId.data.map((m) => m.id).sort(), ['abc-1', 'abc-2'], 'named, ids are searched')
})

test('get search: composes with limit (pagination)', async (t) => {
  const { db } = await bootstrapped(t)
  for (let i = 0; i < 6; i++) await db.put('messages', { id: `m${i}`, text: `room ${i}` })
  await db.put('messages', { id: 'x', text: 'other' })
  const r = await db.get('messages', { search: 'room', limit: 3 })
  t.is(r.data.length, 3, 'page capped to limit')
  t.is(r.total, 6, 'total counts the matches, not the page')
})

test('get search: the matches of the whole list, in index order, reversed and paged', async (t) => {
  const { db } = await bootstrapped(t)
  const texts = ['Room b', 'other', 'room A', 'rooM c', 'none', 'Róom d', 'room e']
  for (const [i, text] of texts.entries()) await db.put('messages', { id: `${7 - i}`, text })
  await db.put('messages', { id: '5', text: 'room again' })
  const all = (await db.get('messages')).data
  const hits = all.filter((m) => searchHit(m, 'ROOM'))
  t.alike(
    hits.map((m) => m.text),
    ['Room b', 'room again', 'rooM c', 'Róom d', 'room e'],
    'the matches, in index order'
  )
  for (const reverse of [false, true]) {
    const want = reverse ? [...hits].reverse() : hits
    const r = await db.get('messages', { search: 'ROOM', reverse })
    t.alike(r.data, want, `same rows, same order${reverse ? ', reversed' : ''}`)
    t.is(r.total, 5)
    const page = await db.get('messages', { search: 'ROOM', reverse, limit: 2 })
    t.alike(page.data, want.slice(0, 2), 'a page is the first matches')
    t.is(page.total, 5)
  }
})

test('get search: no match returns an empty page', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { id: 'm1', text: 'hello' })
  const r = await db.get('messages', { search: 'zzz' })
  t.is(r.data.length, 0)
})

test('get search: substring matches inside a field', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { id: 'm1', text: 'John Smith' })
  await db.put('messages', { id: 'm2', text: 'Bob Jones' })
  const r = await db.get('messages', { search: 'smith' })
  t.alike(
    r.data.map((m) => m.id),
    ['m1'],
    "'smith' is a substring of 'John Smith'"
  )
})

test('get search: every term must match (AND)', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { id: 'm1', text: 'John Smith' })
  await db.put('messages', { id: 'm2', text: 'John Doe' })
  const r = await db.get('messages', { search: 'jo sm' })
  t.alike(
    r.data.map((m) => m.id),
    ['m1'],
    "'jo sm' → both 'jo' and 'sm' must appear"
  )
})

test('get search: folds case and diacritics', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { id: 'm1', text: 'José García' })
  const r = await db.get('messages', { search: 'jose' })
  t.is(r.data.length, 1, "'jose' matches 'José'")
})

test('get search: fields restricts which fields are searched', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { id: 'alpha-1', text: 'hello' })
  await db.put('messages', { id: 'm2', text: 'alpha' })
  const r = await db.get('messages', { search: 'alpha', fields: ['text'] })
  t.alike(
    r.data.map((m) => m.id),
    ['m2'],
    'only the text field is searched, not the id'
  )
})

test('total honors search', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { id: 'm1', text: 'apple' })
  await db.put('messages', { id: 'm2', text: 'apricot' })
  await db.put('messages', { id: 'm3', text: 'banana' })
  t.is((await db.get('messages', { search: 'ap' })).total, 2, 'total matches the search filter')
})

test('get: an indexed-field query routes to the secondary index', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { id: 'm1', text: 'alpha' })
  await db.put('messages', { id: 'm2', text: 'beta' })
  await db.put('messages', { id: 'm3', text: 'alpha' })
  const r = await db.get('messages', { text: 'alpha' })
  t.alike(
    r.data.map((x) => x.id).sort(),
    ['m1', 'm3'],
    'exact field matches via the @cero/messages-by-text index'
  )
})

test('get: a non-indexed field equality filters in memory, not silently ignored', async (t) => {
  const { db } = await bootstrapped(t)
  const a = b4a.from('aaaa')
  const b = b4a.from('bbbb')
  await db.put('messages', { text: 'm', attachment: a })
  await db.put('messages', { text: 'n', attachment: b })
  const r = await db.get('messages', { attachment: a })
  t.is(r.data.length, 1, 'only the matching row, not the whole collection')
  t.ok(b4a.equals(r.data[0].attachment, a), 'the matching row is returned')
})

test('get: an indexed-field query still applies a co-passed search filter', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { text: 'alpha' })
  await db.put('messages', { text: 'alpha' })
  const r = await db.get('messages', { text: 'alpha', search: 'zzz' })
  t.is(r.data.length, 0, 'search co-applies on the index path — not dropped')
})

test('an indexed-field query totals what it returns', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { id: 'm1', text: 'alpha' })
  await db.put('messages', { id: 'm2', text: 'beta' })
  await db.put('messages', { id: 'm3', text: 'alpha' })
  const r = await db.get('messages', { text: 'alpha' })
  t.is(r.data.length, 2, 'get matches via the index')
  t.is(r.total, 2, 'total agrees')
})

test('get: an indexed-field query pushes reverse/limit down to the index', async (t) => {
  const { db } = await bootstrapped(t)
  for (let i = 0; i < 4; i++) {
    await db.put('messages', { id: `m${i}`, text: i % 2 ? 'odd' : 'even' })
  }

  const query = { text: 'even', reverse: true, limit: 1 }
  const r = await db.get('messages', query)
  t.alike(
    r.data.map((m) => m.id),
    ['m2'],
    'last even row'
  )
  t.is(r.total, null, 'full page, total skipped: one read')
  const { path, range } = plan(db.ref('messages'), query)
  t.ok(path.endsWith('/messages-by-text'), 'served by the secondary index')
  t.is(range.limit, 1, 'limit reached hyperdb')
})

test('get reverse returns reversed index order', async (t) => {
  const { db } = await bootstrapped(t)
  for (const text of ['a', 'b', 'c', 'd', 'e']) await db.put('messages', { text })
  const r = await db.get('messages', { reverse: true })
  t.alike(
    r.data.map((m) => m.text),
    ['e', 'd', 'c', 'b', 'a'],
    'reversed index order'
  )
  t.is(r.total, 5)
})

test('get reverse+limit returns the last N reversed (reverse before limit)', async (t) => {
  const { db } = await bootstrapped(t)
  for (const text of ['a', 'b', 'c', 'd', 'e']) await db.put('messages', { text })
  const r = await db.get('messages', { reverse: true, limit: 2 })
  t.alike(
    r.data.map((m) => m.text),
    ['e', 'd'],
    'last two reversed — not the first two reversed'
  )
  t.is(r.total, null, 'limited read skips the count (T2.1 lazy total)')
  t.is(r.size, 2)
})

test('get with limit:0 is an empty page', async (t) => {
  const { db } = await bootstrapped(t)
  for (let i = 0; i < 3; i++) await db.put('messages', { id: `id-${i}`, text: `t${i}` })
  const r = await db.get('messages', { limit: 0 })
  t.alike(r.data, [], 'limit:0 yields an empty page')
  t.is(r.size, 0)
  t.is((await db.get('messages', { limit: 0, total: true })).total, 3, 'total on request')
})

// ─── operator surface: single ─────────────────────────────────────────────

test('set on single: insert then overwrite', async (t) => {
  const { db } = await bootstrapped(t)
  await db.set('profile', { name: 'alice' })
  let r = await db.get('profile')
  t.is(r.data.name, 'alice')
  await db.set('profile', { name: 'bob' })
  r = await db.get('profile')
  t.is(r.data.name, 'bob')
})

test('get on missing single returns null', async (t) => {
  const { db } = await bootstrapped(t)
  const { data } = await db.get('profile')
  t.is(data, null)
})

// ─── watch ────────────────────────────────────────────────────────────────

test('watch emits initial snapshot then updates', async (t) => {
  const { db } = await bootstrapped(t)
  await db.set('profile', { name: 'initial' })

  const stream = db.watch('profile')
  const observed = observe(t, stream, [
    (snap) => t.is(snap.data.name, 'initial'),
    (snap) => t.is(snap.data.name, 'updated')
  ])

  await db.set('profile', { name: 'updated' })
  await observed

  stream.destroy()
})

test('watch returns a Readable', async (t) => {
  const { db } = await bootstrapped(t)
  const stream = db.watch('messages')
  t.ok(stream instanceof Readable)
  stream.destroy()
})

// an update tick is scoped to the collection it touched, so a busy
// collection does not re-run every other watcher's query
test('watch: a write to another collection does not re-run the watcher query', async (t) => {
  const { db } = await bootstrapped(t)
  await db.set('profile', { name: 'before' })

  // one persistent listener — a re-attached once('data') misses snapshots the
  // stream pushed while nobody listened (streamx buffers but stays paused)
  const snaps = []
  const stream = db.watch('profile')
  t.teardown(() => stream.destroy())
  stream.on('data', (s) => snaps.push(s))
  await waitFor(() => snaps.length > 0 || null)

  // the tick a watch re-runs its query on
  let ticks = 0
  t.teardown(db.onUpdate('profile', () => ticks++))
  for (let i = 0; i < 3; i++) await db.put('messages', { text: `m${i}` })
  await db.set('profile', { name: 'after' })
  const snap = await waitFor(() => snaps.find((s) => s.data.name === 'after') || null)
  t.is(snap.data.name, 'after', 'its own ref still wakes it')
  t.is(ticks, 1, 'the message writes never woke the profile watcher')
})

// ─── bootstrap ────────────────────────────────────────────────────────────

test('bootstrap: first-device becomes writable', async (t) => {
  const { db } = await makeDb(t)
  t.is(db.writable, true, 'identity-keypair writable by default')
  const { writer, id } = await db.bootstrap({ name: 'phone', isMobile: true })
  t.ok(b4a.isBuffer(writer.publicKey))
  t.ok(b4a.isBuffer(writer.secretKey))
  t.ok(b4a.isBuffer(id))
  t.is(db.writable, true)
})

test('bootstrap: appends an add-writer (devices collection has 1)', async (t) => {
  const { db } = await bootstrapped(t)
  const { data: devices } = await db.get('devices', {})
  t.ok(devices.length >= 1)
})

// ─── device naming lives on the device row, not the writer/claim op ─────────

test('bootstrap: names the owner device via set-device', async (t) => {
  const { db } = await makeDb(t)
  await db.bootstrap({ name: 'phone', isMobile: true })
  const { data: devices } = await db.get('devices', {})
  t.is(devices.length, 1, 'one device')
  t.is(devices[0].name, 'phone', 'name comes from bootstrap opts')
  t.is(devices[0].isMobile, true, 'isMobile carried onto the device row')
  t.ok(devices[0].memberId, 'device backlinks to a member')
  t.ok(devices[0].createdAt, 'createdAt preserved from add-writer')
})

test('add-writer: creates a bare device — never bakes in a name', async (t) => {
  const { db, identity } = await bootstrapped(t)
  const { data: devices } = await db.get('devices', {})
  t.is(devices.length, 1)
  const [added] = devices
  t.is(added.name, 'first', 'set-device named it after the seat')
  t.alike(added.key, identity.device.publicKey, 'the seat kept the device key through set-device')
  t.is(added.memberId, identity.id, 'and it backlinks to the member identity')
  t.ok(added.createdAt, 'and has a createdAt')
})

test('set-device: a set keeps structural fields (memberId + createdAt)', async (t) => {
  const { db } = await makeDb(t)
  await db.bootstrap({ name: 'phone', isMobile: true })
  const { data: before } = await db.get('devices', {})
  const { id, memberId, createdAt } = before[0]
  t.ok(memberId, 'bootstrap device has a member backlink')

  // a set carries the mutable state (name + isMobile); structural fields persist
  await db.call('set-device', { id, name: 'renamed', isMobile: true })

  const { data: after } = await db.get('devices', id)
  t.is(after.name, 'renamed', 'name updated')
  t.is(after.isMobile, true, 'isMobile set')
  t.is(after.memberId, memberId, 'memberId (backlink) preserved')
  t.is(after.createdAt, createdAt, 'createdAt preserved')
})

test('set-device: a device writes only its own record', async (t) => {
  const { db } = await bootstrapped(t)
  const other = z32.encode(b4a.alloc(32, 41))
  await t.exception(
    db.call('set-device', { id: other, name: 'newphone', isMobile: true }),
    /REFUSED/
  )
  t.absent((await db.get('devices', other)).data, 'no record for another device')
})

test('bootstrap: post-bootstrap puts replicate identity', async (t) => {
  const { db } = await bootstrapped(t)
  const { data } = await db.put('messages', { text: 'after bootstrap' })
  t.is(data.text, 'after bootstrap')
})

// ─── claim (same identity, new device) ────────────────────────────────────

test('claim: same identity on second db claims against its member record', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })

  const b = await makePeer(t, testnet, {
    identity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })

  // claim waits for the member row itself; the device is named by a later set-device, which
  // the bootstrap tests cover
  await b.db.claim()
  t.ok(b.db.writable, 'b is admitted as a writer after claim')
})

test('claim: a write made while a concurrent write reorders the claim lands', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeer(t, testnet)
  await a.db.bootstrap({ name: 'a' })
  const b = await makePeer(t, testnet, {
    identity: a.identity,
    topic: a.topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await waitFor(async () => (await b.db.get('members', a.identity.id)).data)
  await a.network.suspend()
  await b.network.suspend()
  await b.db.claim({ own: true })
  let written = null
  b.db.bee.once('unwritable', () => {
    written = b.db.put('messages', { id: 'b', text: 'mine' }).then(
      () => 'ok',
      (err) => err.code
    )
  })
  await a.db.put('messages', { id: 'a', text: 'theirs' })
  await a.network.resume()
  await b.network.resume()
  await waitFor(() => written)
  t.is(await written, 'ok', 'the write waits for the reorder and lands')
  await waitFor(async () => (await a.db.get('messages', 'b')).data)
})

test('claim: a close at any step of it rejects CLOSED', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })
  const second = () =>
    makePeer(t, testnet, { identity, topic, key: a.db.key, encryptionKey: a.db.encryptionKey })

  const stamped = await second()
  const stamp = stamped.db._stamp.bind(stamped.db)
  stamped.db._stamp = async (view) => {
    const at = await stamp(view)
    await stamped.db.close()
    return at
  }
  await t.exception(stamped.db.claim(), /CLOSED/, 'closed once it is stamped')

  const appended = await second()
  const { bee } = appended.db
  const append = bee.append.bind(bee)
  bee.append = async (...args) => {
    const at = await append(...args)
    await appended.db.close()
    return at
  }
  await t.exception(appended.db.claim(), /CLOSED/, 'closed once its seat is appended')
})

test('claim: appends nothing until the member row arrives', { timeout: 10000 }, async (t) => {
  const testnet = await makeTestnet(t)
  const { db } = await abandoned(t, testnet)
  // it times out still waiting for the row, never past it to the append
  await t.exception(db.claim({ timeout: 200 }), /waiting for the member row timed out/)
})

test('claim: its wait looks again once the device writes, not only on an update', async (t) => {
  const { db } = await withRole(t, 'owner')
  let seated = false
  const waiting = db._member(2000, async () => seated)
  seated = true
  db.emit('writable')
  t.ok(await waiting.catch(() => false), 'the seat ends it')
})

test("claim: a reader's second device takes no seat", async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const shared = { topic, key: a.db.key, encryptionKey: a.db.encryptionKey }
  const reader = await makePeer(t, testnet, shared)
  await admit(a.db, reader.db, 'reader')

  const second = await makePeer(t, testnet, { ...shared, identity: reader.identity })
  await second.db.claim()
  t.absent(second.db.writable, 'a reader holds no seat')
  t.is(second.db.length, 0, 'and appends nothing')
})

test('claim: a device whose first add-writer was refused claims again and is seated', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const shared = { topic, key: a.db.key, encryptionKey: a.db.encryptionKey }
  const first = await makePeer(t, testnet, shared)
  const b = await makePeer(t, testnet, { ...shared, identity: first.identity })

  // its claim lands before its identity is a member: refused, it leaves no row
  const stamp = await b.db._stamp(b.db.view)
  const seat = b.db._admission(b.db.writerKey)
  const op = b.db.dispatcher.encode(`@${b.db.ns}/add-writer`, seat, stamp)
  await b.db.bee.append(wrap(stamp, op), { optimistic: true })
  await waitFor(async () => (await a.db.bee.system.get(b.db.writerKey))?.length === 1)
  t.absent((await a.db.get('devices', hid.encode(b.db.writerKey))).data, 'refused')

  await admit(a.db, first.db)
  await b.db.claim({ timeout: 10000 })
  t.ok(b.db.writable, 'seated by the claim it makes again')
  t.is(b.db.length, 2, 'a second add-writer, where the first left nothing')
})

test('claim: a device refused for good appends its claim once, and again only on a promise made since', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const b = await makePeer(t, testnet, { topic, key: a.db.key, encryptionKey: a.db.encryptionKey })
  await admit(a.db, b.db)
  await waitFor(() => b.db.writable)

  // its device key removed, every claim it makes is refused; no rotation yet, so it reads on
  a.db.rotation._rotate = async () => {}
  await a.db.call('del-device', { id: hid.encode(b.db.writerKey) })
  await waitFor(() => !b.db.bee.writable)
  const length = b.db.length
  for (let i = 0; i < 3; i++) await t.exception(b.db.claim({ timeout: 1500 }), /timed out/)
  t.is(b.db.length, length + 1, 'three calls, one claim')

  const { Invite } = await import('../../src/pairing/invite.js')
  const { sealJoin } = await import('../../src/pairing/index.js')
  const { Mailbox } = await import('../../src/mailbox/index.js')
  const secret = Identity.randomBytes(32)
  const invite = Invite.create({ key: a.db.key, address: Mailbox.getAddress(secret), own: true })
  const row = { id: b4a.toHex(invite.id), role: 'member', createdAt: 1, secret, reuse: true }
  const stamp = await a.db.write([['add-invite', row]])
  const tablet = new Identity({ seed: b.identity.seed })
  await tablet.ready()
  const kp = Identity.randomKeyPair()
  const core = a.store.get({
    keyPair: kp,
    manifest: { version: a.store.manifestVersion, signers: [{ publicKey: kp.publicKey }] }
  })
  await core.ready()
  t.teardown(() => core.close(), { order: 4 })
  const join = sealJoin(invite, tablet, core.key, Identity.randomBytes(32))
  const op = wrap(stamp, spec.dispatch.encode('@cero/join', join))
  await core.append(Autobee.encodeValue(op, { optimistic: true, encrypted: true, links: [] }))
  await a.db.bee.wakeup({ key: core.key, length: core.length })
  await waitFor(async () => (await b.db.get('requests', hid.encode(core.key))).data?.promised)
  await t.exception(b.db.claim({ timeout: 1500 }), /timed out/)
  t.is(b.db.length, length + 2, 'a promise made to her since: it claims again')
})

test('claim: a device that has its row is not held back by the claim that got it', async (t) => {
  const { db } = await withRole(t, 'reader')
  const { against } = await db._standing()
  await db.bee.local.setUserData('cero/claim', against)
  t.ok(await db._standing(), 'its next claim finds where it stands and returns')
})

// a room with a promise made for `first`, read by `other`, another device of hers
async function promised(t, role) {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const shared = { topic, key: a.db.key, encryptionKey: a.db.encryptionKey }
  const first = await makePeer(t, testnet, shared)
  const tablet = new Identity({ seed: first.identity.seed })
  await tablet.ready()
  const other = await makePeer(t, testnet, { ...shared, identity: tablet })

  const { Invite } = await import('../../src/pairing/invite.js')
  const { sealJoin } = await import('../../src/pairing/index.js')
  const { Mailbox } = await import('../../src/mailbox/index.js')
  const secret = Identity.randomBytes(32)
  const invite = Invite.create({ key: a.db.key, address: Mailbox.getAddress(secret), own: true })
  const row = { id: b4a.toHex(invite.id), role, createdAt: 1, secret }
  const stamp = await a.db.write([['add-invite', row]])
  await waitFor(async () => (await first.db.get('invites', row.id)).data)
  async function join({ db, identity }) {
    const request = sealJoin(invite, identity, db.writerKey, Identity.randomBytes(32))
    const op = db.spec.dispatch.encode(`@${db.ns}/join`, request)
    await db.bee.append(wrap(stamp, op), { optimistic: true })
  }
  await join(first)
  const id = hid.encode(first.db.writerKey)
  await waitFor(async () => (await other.db.get('requests', id)).data?.promised)
  return { a, first, other, tablet, join }
}

test("claim: refused as the device her promise was made for keeps it first, a reader's other device claims as the room then stands and takes no seat", async (t) => {
  const { a, first, other, tablet } = await promised(t, 'reader')

  // its claim is made on her promise, and lands after the device it was made for kept it
  const append = other.db.bee.append.bind(other.db.bee)
  other.db.bee.append = async (...args) => {
    await first.db.claim({ timeout: 10000 })
    await waitFor(async () => (await other.db.get('members', tablet.id)).data)
    return append(...args)
  }
  await other.db.claim({ timeout: 10000 })
  t.is(other.db.length, 1, 'its claim, refused')
  t.absent((await a.db.get('devices', hid.encode(other.db.writerKey))).data, 'leaves no row')
  t.is((await other.db.get('members', tablet.id)).data?.role, 'reader', 'she is a reader')
  t.absent(other.db.writable, 'which holds no seat')
})

test("claim: with own, a promise made for another of her devices is left to it, and this one claims as her member's device", async (t) => {
  const { first, other, tablet } = await promised(t, 'reader')

  const claiming = other.db.claim({ timeout: 10000, own: true })
  const early = await waitFor(() => other.db.length > 0, { timeout: 1500 }).catch(() => false)
  t.absent(early, 'it appends no claim on her promise')
  await first.db.claim({ timeout: 10000 })
  await claiming
  t.is(other.db.length, 0, 'and none once she is a reader')
  t.is((await other.db.get('members', tablet.id)).data?.role, 'reader')
})

// ─── key-type invariants ──────────────────────────────────────────────────

test('the genesis device row is keyed by the writer, bound to the identity', async (t) => {
  const { db, identity } = await bootstrapped(t)
  // The backlink device row must use z32(writer hypercore key) as its id, AND
  // its memberId must match the identity id.
  const { data: device } = await db.get('devices', z32.encode(db.writerKey))
  t.ok(device, 'device row created for the writer')
  t.is(device.memberId, identity.id, 'device.memberId == identity.id')
  // no stray device row keyed by identity.publicKey
  const { data: ghost } = await db.get('devices', identity.id)
  t.absent(ghost, 'no ghost device row keyed by identity.id')
})

test('put on a collection stamps the creator and editor from the writer→member backlink', async (t) => {
  const { db, identity } = await bootstrapped(t)
  const { data: row } = await db.put('messages', { text: 'hello' })
  // Authorship is stamped by the apply handler, so read it back from the view.
  const { data: stored } = await db.get('messages', row.id)
  t.is(stored.createdBy, identity.id)
  t.is(stored.updatedBy, identity.id)
})

// ─── addWriter / removeWriter ─────────────────────────────────────────────

test('removeWriter: rejects non-buffer pk', async (t) => {
  const { db } = await bootstrapped(t)
  await t.exception.all(() => db.removeWriter('not-a-buffer'), /publicKey/)
})

// ─── transactions ─────────────────────────────────────────────────────────

test('tx: multiple writes commit atomically', async (t) => {
  const { db } = await bootstrapped(t)
  let updates = 0
  db.on('update', () => updates++)
  await db.tx(async (tx) => {
    await tx.put('messages', { text: 'one' })
    await tx.put('messages', { text: 'two' })
    await tx.set('profile', { name: 'me' })
  })

  const { data: rows } = await db.get('messages', {})
  t.is(rows.length, 2)
  const { data: profile } = await db.get('profile')
  t.is(profile.name, 'me')

  // One drained queue → one update event, not three.
  await waitFor(() => updates >= 1)
  t.is(updates, 1, 'queue drained as a single batch (one update event)')
})

test('tx: throw inside fn discards queued writes', async (t) => {
  const { db } = await bootstrapped(t)
  const before = (await db.get('messages')).total
  await t.exception.all(
    () =>
      db.tx(async (tx) => {
        await tx.put('messages', { text: 'never' })
        throw new Error('oops')
      }),
    /oops/
  )
  const after = (await db.get('messages')).total
  t.is(after, before, 'no writes landed')
})

test('tx: a rolled-back transaction does not swallow unrelated concurrent writes', async (t) => {
  const { db } = await bootstrapped(t)
  let entered, release
  const started = new Promise((r) => (entered = r))
  const gate = new Promise((r) => (release = r))

  const failing = db.tx(async (tx) => {
    entered()
    await tx.put('messages', { text: 'doomed' })
    await gate
    throw new Error('rollback')
  })

  // an unrelated write on the database itself, landing mid-transaction
  await started
  const stray = db.put('messages', { text: 'stray' })
  release()

  await t.exception(failing, /rollback/, 'the transaction rolled back')
  await stray
  const { data } = await db.get('messages', {})
  t.ok(
    data.find((m) => m.text === 'stray'),
    'the unrelated write landed despite the rollback'
  )
  t.absent(
    data.find((m) => m.text === 'doomed'),
    'the transaction write was discarded'
  )
})

test('tx: a write through the handle after its fn returned is refused', async (t) => {
  const { db } = await bootstrapped(t)
  let committed, failed
  await db.tx(async (tx) => {
    committed = tx
    await tx.put('messages', { text: 'in' })
  })
  await t.exception(
    db.tx(async (tx) => {
      failed = tx
      throw new Error('oops')
    }),
    /oops/
  )
  await t.exception(committed.put('messages', { text: 'late' }), /after its fn returned/)
  await t.exception(failed.put('messages', { text: 'late' }), /after its fn returned/)
  const { data } = await db.get('messages', {})
  t.alike(
    data.map((m) => m.text),
    ['in'],
    'only the batch landed'
  )
})

test('tx: nested tx joins outer', async (t) => {
  const { db } = await bootstrapped(t)
  let updates = 0
  db.on('update', () => updates++)
  await db.tx(async (tx) => {
    await tx.put('messages', { text: 'a' })
    await tx.tx(async (nested) => {
      await nested.put('messages', { text: 'b' })
    })
  })
  await waitFor(() => updates >= 1)
  t.is(updates, 1, 'nested tx joins outer — one update event')
  const { data } = await db.get('messages', {})
  t.is(data.length, 2)
})

// ─── hooks ────────────────────────────────────────────────────────────────

test('before("put"): returning false refuses the write', async (t) => {
  const { db } = await bootstrapped(t)
  db.before('put', async (ctx) => {
    if (ctx.row.text === 'block') return false
  })

  await t.exception(() => db.put('messages', { text: 'block' }), /refused by hook/)
  const r = await db.put('messages', { text: 'ok' })
  t.is(r.data.text, 'ok')

  const { data } = await db.get('messages', {})
  t.is(data.length, 1)
})

test('before("put"): a hook that throws refuses too', async (t) => {
  const { db } = await bootstrapped(t)
  db.before('put', async () => {
    throw new Error('nope')
  })

  const err = await db.put('messages', { text: 'x' }).catch((e) => e)
  t.is(err.code, 'REFUSED', 'a rule that errors refuses instead of diverging peers')
  t.ok(/nope/.test(err.message), 'and carries the rule error')
  const { data } = await db.get('messages', {})
  t.is(data.length, 0)
})

test('before("put"): mutation in hook rewrites the stored row', async (t) => {
  const { db } = await bootstrapped(t)
  db.before('put', async (ctx) => {
    ctx.row.text = ctx.row.text.toUpperCase()
  })

  const { data: submitted } = await db.put('messages', { text: 'hello' })
  t.is(submitted.text, 'hello', 'the call returns the row it submitted')
  const { data } = await db.get('messages', submitted.id)
  t.is(data.text, 'HELLO', 'the hook decides what lands')
})

test('before("put"): a row the hook moves, or writes itself, lands over the row there as it stands then', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { text: 'kept' })
  const [kept] = (await db.get('messages')).data
  db.before('put', async (ctx) => {
    if (ctx.row.text === 'moved') ctx.row.id = kept.id
    if (ctx.row.text === 'twice') await ctx.put('messages', { id: ctx.row.id, text: 'first' })
  })

  await db.put('messages', { text: 'moved' })
  const { data: moved } = await db.get('messages', kept.id)
  t.is(moved.text, 'moved', 'the hook decides where it lands')
  t.is(moved.index, kept.index, 'and it keeps the place of the row there')
  t.is(moved.createdAt, kept.createdAt, 'and when that was first written')

  const { data: submitted } = await db.put('messages', { text: 'twice' })
  const { data: twice } = await db.get('messages', submitted.id)
  t.is(twice.text, 'twice')
  t.is(twice.index, kept.index + 1, 'it keeps the place of the row its hook wrote')
})

test('multiple before hooks chain in registration order', async (t) => {
  const { db } = await bootstrapped(t)
  const calls = []
  db.before('put', async () => {
    calls.push('a')
  })
  db.before('put', async () => {
    calls.push('b')
  })
  await db.put('messages', { text: 'x' })
  // the writer runs its hooks twice: once in the dry run, once at apply
  t.alike(calls, ['a', 'b', 'a', 'b'])
})

test('removing a repeated hook twice preserves the first registration and its order', async (t) => {
  const { db } = await bootstrapped(t)
  const calls = []
  const mark = () => calls.push('first')
  db.before('put', mark)
  db.before('put', () => calls.push('second'))
  const off = db.before('put', mark)
  off()
  off()
  await db.put('messages', { text: 'saved' })
  t.alike(calls, ['first', 'second', 'first', 'second'])
})

test('removing hooks during a write leaves both phases of that run intact', async (t) => {
  const { db } = await bootstrapped(t)
  const calls = []
  db.before('put', () => {
    calls.push('start')
    before()
    after()
  })
  const before = db.before('put', () => calls.push('before'))
  const after = db.after('put', () => calls.push('after'))
  await db.put('messages', { text: 'saved' })
  t.alike(calls, ['start', 'before', 'after', 'start'], 'only the dry run still has both rules')
})

test('first before hook to return false short-circuits', async (t) => {
  const { db } = await bootstrapped(t)
  const calls = []
  db.before('put', async () => {
    calls.push('a')
    return false
  })
  db.before('put', async () => {
    calls.push('b')
  })
  await t.exception(() => db.put('messages', { text: 'x' }), /refused by hook/)
  t.alike(calls, ['a'])
})

test('after("put") fires with the applied row', async (t) => {
  const { db } = await bootstrapped(t)
  let seen = null
  db.after('put', async (ctx) => {
    seen = ctx
  })
  await db.put('messages', { text: 'observed' })
  t.ok(seen)
  t.is(seen.op, 'put')
  t.is(seen.name, 'messages')
  t.is(seen.row.text, 'observed')
  t.is(seen.existing, null, 'no row under that id before the op')
})

test('after("put") writes a derived row through ctx.put', async (t) => {
  const { db } = await bootstrapped(t)
  db.after('put', async (ctx) => {
    await ctx.put('records', { id: `a-${ctx.row.id}`, text: ctx.row.text })
  })
  const { data: row } = await db.put('messages', { text: 'audited' })
  const { data } = await db.get('records', `a-${row.id}`)
  t.is(data?.text, 'audited', 'the derived row landed in the same transaction')
})

test('a hook knows the writing device and the op time, and ctx.put resolves the row it stored', async (t) => {
  const { db } = await bootstrapped(t)
  let seen = null
  db.after('put', async (ctx) => {
    if (ctx.name !== 'messages') return
    const { data } = await ctx.put('records', { text: ctx.row.text })
    seen = { device: ctx.device, ts: ctx.ts, data }
  })
  const before = Date.now()
  await db.put('messages', { text: 'a' })
  t.is(seen.device, hid.encode(db.writerKey), 'the device that wrote the op')
  t.ok(seen.ts >= before, 'the time of its node')
  const { data: stored } = await db.get('records', seen.data.id)
  t.alike(seen.data, stored, 'the row as stored, its minted id included')
})

test('a ctx.put over an id keeps createdAt and ignores the timestamps it passes', async (t) => {
  const { db } = await bootstrapped(t)
  db.after('put', (ctx) => {
    if (ctx.name !== 'messages') return
    return ctx.put('records', { id: 'r', text: ctx.row.text, createdAt: 1, updatedAt: 1 })
  })
  await db.put('messages', { text: 'a' })
  const { data: first } = await db.get('records', 'r')
  t.not(first.createdAt, 1, 'stamped at its op, not by the hook')

  // a row whose own times are long gone: the derived one takes the time its node was written
  const before = Date.now()
  await db.write([['add-messages', { id: 'm2', text: 'b', createdAt: 5, updatedAt: 5 }]])
  const { data: second } = await db.get('records', 'r')
  t.is(second.createdAt, first.createdAt, 'createdAt is when the id was first written')
  t.ok(second.updatedAt >= before, 'updatedAt is its node’s time, not the row’s')
})

test('a ctx write is held to the fields as a direct write is', async (t) => {
  const { db } = await bootstrapped(t)
  const writes = [
    (ctx) => ctx.put('records', { text: 'x', bogus: 1 }),
    (ctx) => ctx.set('records', { id: 'r', bogus: 1 }),
    (ctx) => ctx.put('tasks', { done: true })
  ]
  for (const write of writes) {
    const off = db.after('put', (ctx) => (ctx.name === 'messages' ? write(ctx) : null))
    const err = await db.put('messages', { text: 'm' }).catch((e) => e)
    off()
    t.is(err.code, 'REFUSED', 'the op whose hook wrote it is refused')
    t.ok(/INVALID/.test(err.message), err.message)
  }
})

test('after("del") removes a derived row through ctx.del', async (t) => {
  const { db } = await bootstrapped(t)
  db.after('put', (ctx) => ctx.put('records', { id: `a-${ctx.row.id}`, text: ctx.row.text }))
  db.after('del', (ctx) => ctx.del('records', `a-${ctx.id}`))
  const { data: row } = await db.put('messages', { text: 'x' })
  t.ok((await db.get('records', `a-${row.id}`)).data, 'derived row written')
  await db.del('messages', row.id)
  t.absent((await db.get('records', `a-${row.id}`)).data, 'and removed in the op that deleted it')
})

test('a hook write wakes watchers of the collection it wrote', async (t) => {
  const { db } = await bootstrapped(t)
  db.after('put', (ctx) => ctx.put('records', { id: `a-${ctx.row.id}`, text: ctx.row.text }))
  const seen = []
  const stream = db.watch('records')
  stream.on('data', ({ data }) => seen.push(data.length))
  t.teardown(() => stream.destroy())
  await waitFor(() => seen.length > 0 || null)

  await db.put('messages', { text: 'x' })
  await waitFor(() => (seen.includes(1) ? true : null))
  t.pass('the derived row reached a subscriber')
})

test('after("put") does not fire when before refuses', async (t) => {
  const { db } = await bootstrapped(t)
  let after = 0
  db.before('put', async () => false)
  db.after('put', async () => {
    after++
  })
  await t.exception(() => db.put('messages', { text: 'x' }), /refused by hook/)
  t.is(after, 0)
})

test('an operator running beside a waiting hook is not refused as inside it', async (t) => {
  const { db } = await bootstrapped(t)
  let release
  const held = new Promise((resolve) => (release = resolve))
  const entered = new Promise((resolve) =>
    db.after('put', async (ctx) => {
      if (ctx.name !== 'messages') return
      resolve()
      await held
    })
  )
  const writing = db.put('messages', { text: 'a' })
  await entered
  const read = await db.get('records').catch((e) => e)
  release()
  await writing
  t.absent(read instanceof Error, read?.message ?? 'read beside the hook')
})

test('an operator called inside a hook throws INVALID', async (t) => {
  const { db } = await bootstrapped(t)
  let err = null
  db.before('put', async () => {
    try {
      await db.put('messages', { text: 'nested' })
    } catch (e) {
      err = e
    }
  })
  await db.put('messages', { text: 'outer' })
  t.is(err?.code, 'INVALID')
  t.ok(/inside a hook/.test(err.message), 'points at the ctx operators')
})

test('hooks fire on builtin refs as on schema refs', async (t) => {
  const { db, identity } = await bootstrapped(t)
  const seen = new Set()
  for (const op of ['put', 'set', 'del']) {
    db.before(op, (ctx) => void seen.add(`before ${ctx.op} ${ctx.name} ${ctx.role}`))
    db.after(op, (ctx) => void seen.add(`after ${ctx.op} ${ctx.name} ${ctx.role}`))
  }
  await db.set('members', { id: identity.id, name: 'renamed' })
  await db.call('add-invite', { id: 'inv', role: 'member', createdAt: 1 })
  await db.del('invites', 'inv')
  await db.put('handles', { type: 'room', key: b4a.alloc(32) })
  t.alike([...seen].sort(), [
    'after del invites owner',
    'after put handles owner',
    'after put invites owner',
    'after set members owner',
    'before del invites owner',
    'before put handles owner',
    'before put invites owner',
    'before set members owner'
  ])

  db.before('set', (ctx) => ctx.name !== 'members' || ctx.row.name !== 'blocked')
  await t.exception(db.set('members', { id: identity.id, name: 'blocked' }), /refused by hook/)
  t.is((await db.get('members', identity.id)).data.name, 'renamed', 'a builtin write refused')
})

// ─── events ───────────────────────────────────────────────────────────────

test('"update" event fires on commit', async (t) => {
  const { db } = await bootstrapped(t)
  let count = 0
  db.on('update', () => count++)
  await db.put('messages', { text: 'x' })
  await waitFor(() => count > 0)
  t.ok(count > 0)
})

// ─── replication ─────────────────────────────────────────────────────────
//
// Multi-writer replication is the core feature of an autobee-backed db.
// These tests bring up 2+ networked databases on a shared testnet and
// assert convergence under a variety of scenarios: simple propagation,
// concurrent writes, writer admission/removal, recovery, and hook behavior
// across the network boundary.

test('replication: two databases converge on testnet', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })
  await a.db.put('messages', { text: 'from a' })

  const b = await makePeer(t, testnet, {
    identity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await b.db.bootstrap({ recovering: true })

  await waitForConnection(a.network)
  await waitForConnection(b.network)

  const hit = await waitFor(async () => {
    const { data } = await b.db.get('messages', {})
    return data.length > 0 ? data : null
  })
  t.ok(hit, 'b saw a row from a')
  t.is(hit[0].text, 'from a')
})

test('replication: put propagates A → B', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })
  const { data: row } = await a.db.put('messages', { text: 'hello' })

  const b = await makePeer(t, testnet, {
    identity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await b.db.bootstrap({ recovering: true })

  await waitForConnection(a.network)
  await waitForConnection(b.network)

  const seen = await waitFor(async () => {
    const { data } = await b.db.get('messages', row.id)
    return data || null
  })
  t.ok(seen, 'b saw row by id')
  t.is(seen.text, 'hello')
})

test('replication: set on single propagates A → B', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })
  await a.db.set('profile', { name: 'alice' })

  const b = await makePeer(t, testnet, {
    identity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await b.db.bootstrap({ recovering: true })

  await waitForConnection(a.network)
  await waitForConnection(b.network)

  const profile = await waitFor(async () => {
    const { data } = await b.db.get('profile')
    return data && data.name === 'alice' ? data : null
  })
  t.ok(profile, 'b saw profile')
  t.is(profile.name, 'alice')
})

test('replication: del propagates A → B (row disappears)', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })
  const { data: row } = await a.db.put('messages', { text: 'soon-gone' })

  const b = await makePeer(t, testnet, {
    identity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await b.db.bootstrap({ recovering: true })

  await waitForConnection(a.network)
  await waitForConnection(b.network)

  // First confirm B saw the row.
  const before = await waitFor(async () => {
    const { data } = await b.db.get('messages', row.id)
    return data || null
  })
  t.ok(before, 'b saw row before del')

  await a.db.del('messages', row.id)

  const gone = await waitFor(async () => {
    const { data } = await b.db.get('messages', row.id)
    return data === null ? true : null
  })
  t.ok(gone, 'b saw row disappear after del')
})

test('replication: concurrent puts from two writers — both rows visible to both', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })

  // Give B its own writer keypair (different identity, just used as a writer).
  // Encryption key must be shared so B can decrypt the autobee state.
  const bIdentity = new Identity()
  await bIdentity.ready()
  const b = await makePeer(t, testnet, {
    identity: bIdentity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await waitForConnection(a.network)
  await waitForConnection(b.network)

  // B joins A's database as a member.
  await admit(a.db, b.db)

  // Wait for B to become writable.
  await waitFor(() => b.db.writable)
  t.ok(b.db.writable, 'b became writable after addWriter')

  // Each side writes concurrently.
  const [ra, rb] = await Promise.all([
    a.db.put('messages', { text: 'from-a' }),
    b.db.put('messages', { text: 'from-b' })
  ])
  t.ok(ra.data.id && rb.data.id)

  // Both rows should land on both peers.
  const onA = await waitFor(async () => {
    const { data } = await a.db.get('messages', {})
    return data.length >= 2 ? data : null
  })
  const onB = await waitFor(async () => {
    const { data } = await b.db.get('messages', {})
    return data.length >= 2 ? data : null
  })
  t.ok(onA && onB, 'both sides converged on two rows')

  const aTexts = onA.map((r) => r.text).sort()
  const bTexts = onB.map((r) => r.text).sort()
  t.alike(aTexts, ['from-a', 'from-b'])
  t.alike(bTexts, ['from-a', 'from-b'])
})

test('replication: addWriter promotes B → B can put → A sees', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })

  const bIdentity = new Identity()
  await bIdentity.ready()
  const b = await makePeer(t, testnet, {
    identity: bIdentity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await waitForConnection(a.network)
  await waitForConnection(b.network)

  t.is(b.db.writable, false, 'b is not writable before its join')

  await admit(a.db, b.db)
  await waitFor(() => b.db.writable)
  t.ok(b.db.writable, 'b became writable after admission')

  const { data: row } = await b.db.put('messages', { text: 'from-b' })

  const onA = await waitFor(async () => {
    const { data } = await a.db.get('messages', row.id)
    return data || null
  })
  t.ok(onA, 'a saw b row')
  t.is(onA.text, 'from-b')
})

test('replication: removeWriter — B can no longer write', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })

  const bIdentity = new Identity()
  await bIdentity.ready()
  const b = await makePeer(t, testnet, {
    identity: bIdentity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await waitForConnection(a.network)
  await waitForConnection(b.network)

  await admit(a.db, b.db)
  await waitFor(() => b.db.writable)
  t.ok(b.db.writable, 'b writable after its join')

  // B writes once successfully so we have a baseline.
  const { data: r1 } = await b.db.put('messages', { text: 'still-allowed' })
  await waitFor(async () => {
    const { data } = await a.db.get('messages', r1.id)
    return data || null
  })

  await a.db.removeWriter(b.db.keyPair.publicKey)

  // B should observe its writer admission revoked.
  const lostWritable = await waitFor(() => b.db.writable === false)
  t.ok(lostWritable, 'b became non-writable after removeWriter')
})

test('replication: bootstrap recovery — same identity, second device, no fork', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })
  await a.db.put('messages', { text: 'before-recovery' })

  // Second device, same identity, joins later with the existing key.
  const b = await makePeer(t, testnet, {
    identity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await waitForConnection(a.network)
  await waitForConnection(b.network)

  // Recovery: wait for A's state, then append a fresh add-writer claim.
  await b.db.bootstrap({ name: 'b', recovering: true })
  t.ok(b.db.writable, 'b writable after recovery bootstrap')

  // B writes; A should see it (no fork).
  const { data: row } = await b.db.put('messages', { text: 'after-recovery' })

  const seenOnA = await waitFor(async () => {
    const { data } = await a.db.get('messages', row.id)
    return data || null
  })
  t.ok(seenOnA, 'a saw b row after recovery')
  t.is(seenOnA.text, 'after-recovery')

  // Both sides converge on both messages.
  const onA = await waitFor(async () => {
    const { data } = await a.db.get('messages', {})
    return data.length >= 2 ? data : null
  })
  const onB = await waitFor(async () => {
    const { data } = await b.db.get('messages', {})
    return data.length >= 2 ? data : null
  })
  t.ok(onA && onB, 'both peers converge')
  t.alike(onA.map((r) => r.text).sort(), ['after-recovery', 'before-recovery'])
  t.alike(onB.map((r) => r.text).sort(), ['after-recovery', 'before-recovery'])
})

test('replication: claim() — same identity, second device, admitted by A’s member entry', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })

  const b = await makePeer(t, testnet, {
    identity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await b.db.bootstrap({ recovering: true })

  await waitForConnection(a.network)
  await waitForConnection(b.network)

  // Wait until B sees the member entry.
  const member = await waitFor(async () => {
    const { data } = await b.db.get('members', identity.id)
    return data || null
  })
  t.ok(member, 'b saw member entry from a')

  await b.db.claim()

  // A admits the new writer; b becomes writable.
  await waitFor(() => b.db.writable)
  t.ok(b.db.writable, 'b writable after claim()')

  // And b's writes flow to a.
  const { data: row } = await b.db.put('messages', { text: 'claimed' })
  const seen = await waitFor(async () => {
    const { data } = await a.db.get('messages', row.id)
    return data || null
  })
  t.ok(seen, 'a saw b row after claim')
})

test('replication: with nobody else there, a wait for what this device wrote ends false at its timeout', async (t) => {
  const { db } = await makeDb(t)
  await db.bootstrap({ name: 'alone' })
  await db.put('messages', { text: 'unheard' })
  t.is(await db.waitHeld({ timeout: 200 }), false, 'nobody holds it')
  t.is(await db.waitHeld({ applied: true, timeout: 200 }), false, 'and nobody applied it')
})

test('replication: heard once another device writes over what this one wrote, not once a peer holds it, and never by a removed device', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const b = await makePeer(t, testnet, { topic, key: a.db.key, encryptionKey: a.db.encryptionKey })
  await waitForConnection(a.network)
  await waitForConnection(b.network)
  await admit(a.db, b.db)
  await waitFor(() => b.db.writable)
  const seat = await waitFor(
    async () => (await a.db.get('devices', hid.encode(b.db.writerKey))).data
  )

  const { data: row } = await a.db.put('messages', { text: 'from-a' })
  const removed = a.db.waitHeld({ applied: true, except: [seat.key], timeout: 30000 })
  await a.db.waitHeld()
  await waitFor(async () => (await b.db.get('messages', row.id)).data)
  t.absent(
    await a.db.waitHeld({ applied: true, timeout: 500 }),
    'a peer that holds it has not heard it'
  )

  const heard = a.db.waitHeld({ applied: true, timeout: 15000 })
  await b.db.put('messages', { text: 'from-b' })
  t.ok(await heard, 'heard once the other device writes over it')
  t.absent(
    await a.db.waitHeld({ applied: true, except: [seat.key], timeout: 1000 }),
    'never by a removed device'
  )
  await a.db.close()
  t.absent(await removed.catch(() => false), 'and a wait cut short by a close hears nothing')
})

test('replication: after("put") on A fires for B-originated writes', async (t) => {
  // hooks run at apply, so every peer runs them on every op, whoever wrote it
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })

  const bIdentity = new Identity()
  await bIdentity.ready()
  const b = await makePeer(t, testnet, {
    identity: bIdentity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await waitForConnection(a.network)
  await waitForConnection(b.network)

  await admit(a.db, b.db, 'member')
  await waitFor(() => b.db.writable)

  const seen = []
  a.db.after('put', (ctx) => {
    seen.push(ctx.row.text)
  })

  const { data: row } = await b.db.put('messages', { text: 'from-b' })
  await waitFor(async () => {
    const { data } = await a.db.get('messages', row.id)
    return data || null
  })

  t.alike(seen, ['from-b'], "a ran its hook when b's op applied")
})

test('replication: a join fires put on members, its after hook writes as the joiner', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const after = {
    put: (ctx) => {
      if (ctx.name === 'members') return ctx.put('messages', { text: `joined ${ctx.row.id}` })
    }
  }
  const a = await makePeer(t, testnet, { topic, after })
  await a.db.bootstrap({ name: 'a' })
  const b = await makePeer(t, testnet, {
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey,
    after
  })
  await waitForConnection(a.network)
  await waitForConnection(b.network)

  await admit(a.db, b.db, 'member')
  const { data } = await a.db.get('messages', { text: `joined ${b.identity.id}` })
  t.is(data.length, 1, 'the join ran the hook')
  t.is(data[0]?.createdBy, b.identity.id, 'the joiner created the row once its join landed')
  t.is(data[0]?.updatedBy, b.identity.id, 'the initial edit belongs to the same member')
})

test('replication: a reader leaves on its own, without a writer seat', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const b = await makePeer(t, testnet, { topic, key: a.db.key, encryptionKey: a.db.encryptionKey })
  await waitForConnection(a.network)
  await waitForConnection(b.network)

  await admit(a.db, b.db, 'reader')
  await waitFor(async () => (await b.db.get('members', b.identity.id)).data)
  t.absent(b.db.writable, 'a reader holds no seat')

  await b.db.del('members', b.identity.id)
  await waitFor(async () => !(await a.db.get('members', b.identity.id)).data)
  t.pass('its removal reached the owner')
})

test('replication: a before hook refuses replicated writes on the peer that has it', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })

  const bIdentity = new Identity()
  await bIdentity.ready()
  const b = await makePeer(t, testnet, {
    identity: bIdentity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await waitForConnection(a.network)
  await waitForConnection(b.network)

  await admit(a.db, b.db, 'member')
  await waitFor(() => b.db.writable)

  // only b has the rule
  b.db.before('put', (ctx) => ctx.row.text !== 'blocked')

  const rows = []
  const stream = b.db.changes('messages')
  stream.on('data', (batch) => {
    for (const { next } of batch.changes) if (next) rows.push(next.text)
  })
  t.teardown(() => stream.destroy())

  const applied = []
  b.db.on('apply', ({ name, row }) => {
    if (name === 'messages') applied.push(row.text)
  })

  const { data: kept } = await a.db.put('messages', { text: 'kept' })
  await waitFor(async () => (await b.db.get('messages', kept.id)).data || null)

  const { data: blocked } = await a.db.put('messages', { text: 'blocked' })
  t.ok((await a.db.get('messages', blocked.id)).data, 'a applied its own write, it has no rule')

  await waitFor(() => b.errors.some((e) => e.code === 'REFUSED') || null)
  t.absent((await b.db.get('messages', blocked.id)).data, 'b refused what its rule rejects')
  t.absent(rows.includes('blocked'), 'and never handed it to a subscriber')
  t.absent(applied.includes('blocked'), 'nor announced it')

  // with the rule on both peers the writer learns at its own dry run
  a.db.before('put', (ctx) => ctx.row.text !== 'blocked')
  const err = await a.db.put('messages', { text: 'blocked' }).catch((e) => e)
  t.is(err.code, 'REFUSED', 'refused before it reached the log')
})

test('replication: eventually-consistent — B sees all 5 rows put by A before joining', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })
  for (let i = 0; i < 5; i++) {
    await a.db.put('messages', { id: `m-${i}`, text: `t${i}` })
  }

  const b = await makePeer(t, testnet, {
    identity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await b.db.bootstrap({ recovering: true })

  await waitForConnection(a.network)
  await waitForConnection(b.network)

  const rows = await waitFor(async () => {
    const { data } = await b.db.get('messages', {})
    return data.length >= 5 ? data : null
  })
  t.ok(rows, 'b saw all 5 rows')
  t.alike(rows.map((r) => r.id).sort(), ['m-0', 'm-1', 'm-2', 'm-3', 'm-4'])
})

test('replication: three-peer — A puts, both B and C receive', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })

  const bIdentity = new Identity()
  await bIdentity.ready()
  const cIdentity = new Identity()
  await cIdentity.ready()

  const b = await makePeer(t, testnet, {
    identity: bIdentity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  const c = await makePeer(t, testnet, {
    identity: cIdentity,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })

  await waitForConnection(a.network)
  await waitForConnection(b.network)
  await waitForConnection(c.network)

  await admit(a.db, b.db)
  await admit(a.db, c.db)
  await waitFor(() => b.db.writable)
  await waitFor(() => c.db.writable)

  const { data: row } = await a.db.put('messages', { text: 'broadcast' })

  const onB = await waitFor(async () => {
    const { data } = await b.db.get('messages', row.id)
    return data || null
  })
  const onC = await waitFor(async () => {
    const { data } = await c.db.get('messages', row.id)
    return data || null
  })
  t.ok(onB, 'b saw broadcast')
  t.ok(onC, 'c saw broadcast')
  t.is(onB.text, 'broadcast')
  t.is(onC.text, 'broadcast')
})

// b is away while c writes a little and a writes a long room: b fast-forwards over both and
// reads only what it needs. c is gone by then, only a holds c's core
async function skipped(t, testnet, { mirrors } = {}) {
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic, mirrors })
  await a.db.bootstrap({ name: 'a' })
  const room = { topic, mirrors, key: a.db.key, encryptionKey: a.db.encryptionKey }
  const b = await makePeer(t, testnet, { ...room, identity: new Identity() })
  await admit(a.db, b.db)
  await b.network.suspend()

  const c = await makePeer(t, testnet, { ...room, identity: new Identity() })
  await admit(a.db, c.db)
  await waitFor(() => c.db.writable)
  await c.db.tx(async (tx) => {
    for (let j = 0; j < 30; j++) await tx.put('messages', { text: `c.${j}` })
  })
  const early = { key: c.db.writerKey, length: c.db.length }
  await waitFor(async () => (await a.db.get('messages')).data.length === 30)
  await offline(c)

  for (let i = 0; i < 100; i++) {
    await a.db.tx(async (tx) => {
      for (let j = 0; j < 30; j++) await tx.put('messages', { text: `${i}.${j}` })
    })
  }
  const { data: last } = await a.db.put('messages', { text: 'last from a' })
  await b.network.resume()
  await waitFor(async () => (await b.db.get('messages', last.id)).data, { timeout: 30000 })
  await b.db.put('messages', { text: 'last from b' })
  t.ok(b.db.bee.stats.fastForwards > 0, 'b fast-forwarded over the history')
  return { a, b, early, room, total: 3032 }
}

async function offline({ db, network }) {
  await db.close()
  await network.close()
}

async function current(db, total) {
  const done = async () => (await within(db.get('messages'), 1000))?.data.length === total
  return waitFor(done, { timeout: 15000, interval: 100 }).then(
    () => true,
    () => false
  )
}

// whether db comes to store every block of these cores
async function stores(db, cores, timeout = 15000) {
  const copies = cores.map(({ key }) => db.store.get({ key, active: false }))
  await Promise.all(copies.map((core) => core.ready()))
  const whole = () => copies.every((core, i) => core.contiguousLength >= cores[i].length)
  try {
    return await waitFor(whole, { timeout }).then(
      () => true,
      () => false
    )
  } finally {
    await Promise.all(copies.map((core) => core.close()))
  }
}

// the peer's database closed and opened again from its store, on a new network
async function reopen(t, testnet, { db, store, identity, discovery, network }, room) {
  const keyPair = db.keyPair
  await discovery.destroy()
  await offline({ db, network })
  const { topic, mirrors, key, encryptionKey } = room
  const net = new Network({ bootstrap: testnet.bootstrap, store, mirrors })
  await net.ready()
  const joined = net.join(topic)
  const reopened = new Database({
    store,
    identity,
    network: net,
    spec,
    key,
    encryptionKey,
    keyPair
  })
  await reopened.ready()
  t.teardown(
    async () => {
      await reopened.close().catch(() => {})
      await joined.destroy().catch(() => {})
      await net.close().catch(() => {})
    },
    { order: 5 }
  )
  return reopened
}

// a database's writer core and its views
function written(db) {
  return [db.bee.local, ...db.bee.views()].map(({ key, length }) => ({ key, length }))
}

test('replication: with no mirror a member holds the room', { timeout: 120000 }, async (t) => {
  const testnet = await makeTestnet(t)
  const { a, b, early, room } = await skipped(t, testnet)
  // b is back and applies these itself, while a's view grows on
  for (let i = 0; i < 20; i++) {
    await a.db.tx(async (tx) => {
      for (let j = 0; j < 5; j++) await tx.put('messages', { text: `more.${i}.${j}` })
    })
  }
  const { data: last } = await a.db.put('messages', { text: 'more from a' })
  const total = 3133
  await waitFor(async () => (await b.db.get('messages', last.id)).data)

  t.ok(await stores(b.db, written(a.db)), 'b holds every block a wrote')
  t.ok(await stores(b.db, [early]), 'b holds every block of a writer it skipped entirely')
  await offline(a)

  const listed = await within(b.db.get('messages'), 10000)
  t.is(listed?.data.length, total, 'b lists the whole history with a offline')

  const joiner = await makePeer(t, testnet, { ...room, identity: new Identity() })
  t.ok(await current(joiner.db, total), 'a joiner catches up from b with a offline')
})

test('replication: with mirrors a member stays sparse', { timeout: 120000 }, async (t) => {
  const testnet = await makeTestnet(t)
  const mirror = await makeBlindPeer(t, testnet)
  const { a, b, room, total } = await skipped(t, testnet, { mirrors: [mirror.publicKey] })
  await waitForMirrored(a.db)
  await waitForMirrored(b.db)
  const writer = { key: a.db.writerKey, length: a.db.length }
  await offline(a)

  const listed = await within(b.db.get('messages'), 10000)
  t.is(listed?.data.length, total, 'b lists the whole history through the mirror')

  const joiner = await makePeer(t, testnet, { ...room, identity: new Identity() })
  t.ok(await current(joiner.db, total), 'a joiner catches up through the mirror')

  const core = b.store.get({ key: writer.key, active: false })
  await core.ready()
  t.ok(core.contiguousLength < writer.length, 'b never downloaded what it skipped')
  await core.close()
})

// a member's raw blocks past its last node are no op the room applied: nobody holds them for it
test('replication: a member holds a writer only as far as the room applied it', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const room = { topic, key: a.db.key, encryptionKey: a.db.encryptionKey }
  const s = await makePeer(t, testnet, { ...room, identity: new Identity() })
  await admit(a.db, s.db)
  const applied = { key: s.db.writerKey, length: s.db.length }
  const b = await makePeer(t, testnet, { ...room, identity: new Identity() })
  await waitFor(async () => (await b.db.get('members', s.identity.id)).data)
  const db = await reopen(t, testnet, b, room)

  // active, so s offers this core on every connection, the reopened b's included
  const raw = s.store.get({ key: applied.key })
  await raw.ready()
  t.teardown(() => raw.close(), { order: 4 })
  for (let i = 0; i < 50; i++) await raw.append(b4a.from('not an op'))

  t.ok(await stores(db, [applied]), 'b holds what the room applied')
  const tail = { key: applied.key, length: applied.length + 50 }
  t.absent(await stores(db, [tail], 5000), 'b leaves the rest where it is')
})

// a member that fast-forwards never opens a writer it skipped: the core it holds may be the only session on it, so it
// must sit in the bee's wakeup group, or that writer's next block reaches the device and wakes nothing. Held here
// directly, on cores nobody else opened, so the group is the hold's and not autobee's
test('replication: a held writer sits in the room’s wakeup group; a view stays out', async (t) => {
  const testnet = await makeTestnet(t)
  const { db } = await makePeer(t, testnet, { topic: randomTopic() })
  await db.bootstrap({ name: 'a' })
  const group = db.bee.wakeupCapability?.discoveryKey
  t.ok(group, 'the room has a wakeup group')
  const fresh = async (name) => {
    const core = db.store.get({ name })
    await core.ready()
    return core
  }
  const groupOf = async (key) => {
    const { core } = db._replica._held.get(b4a.toHex(key))
    await core.ready()
    return core.core.header.group?.key || null
  }

  const writer = await fresh('another device')
  db._replica._hold(writer.key, 0)
  t.alike(await groupOf(writer.key), group, 'another device’s writer is in the wakeup group')

  const view = await fresh('a view')
  db._replica._hold(view.key)
  t.is(await groupOf(view.key), null, 'a view is not, or autobee would take it for a writer')
})

// autobee keeps a device's own writer out of the group, so its own blocks never wake it; the room's creator is the
// exception autobee makes itself, its writer being the room's first. A device that joined holds its own writer out
test('replication: a joined device holds its own writer out of the wakeup group', async (t) => {
  const testnet = await makeTestnet(t)
  const { b } = await pairOnTestnet(t, testnet)
  const { db } = b
  await db.bee.local.ready()
  db._replica._hold(db.bee.local.key, 0)
  const { core } = db._replica._held.get(b4a.toHex(db.bee.local.key))
  await core.ready()
  t.ok(db.bee.wakeupCapability, 'the room has a wakeup group')
  t.absent(core.core.header.group, 'its own writer is not in it')
})

// b fast-forwarded while a mirror held the room; reopened without one, it holds the room itself
test('replication: a member reopened without mirrors holds what it skipped before', async (t) => {
  const testnet = await makeTestnet(t)
  const mirror = await makeBlindPeer(t, testnet)
  const { a, b, room } = await skipped(t, testnet, { mirrors: [mirror.publicKey] })
  const db = await reopen(t, testnet, b, { ...room, mirrors: undefined })
  t.ok(await stores(db, written(a.db)), 'b holds every block a wrote')
})

const networkKey = ({ network }) => network.replicator.keyPair.publicKey
const knows = (db, peer) => db.known.some((k) => b4a.equals(k, networkKey(peer)))

test('known: a database remembers the devices it replicated with, and dials them by their keys after a restart', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const room = { topic, key: a.db.key, encryptionKey: a.db.encryptionKey }
  const b = await makePeer(t, testnet, { ...room, identity: new Identity() })
  await admit(a.db, b.db)
  await waitFor(() => knows(a.db, b) && knows(b.db, a))
  t.pass('each remembers the other')

  const theirs = networkKey(a)
  await offline(a)
  const db = await reopen(t, testnet, b, room)
  t.alike(db.known, [theirs], 'read back from its own writer core, with nobody to meet')
  await waitFor(() => db.network.peers.get(b4a.toHex(theirs))?.attemptedAt > 0)
  t.pass('dialed by its key: no topic finds a device that is away')
})

test('known: the list keeps the latest devices up to presence.known, and none at 0', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic, presence: { known: 1 } })
  await a.db.bootstrap({ name: 'a' })
  const room = { topic, key: a.db.key, encryptionKey: a.db.encryptionKey }
  const b = await makePeer(t, testnet, {
    ...room,
    identity: new Identity(),
    presence: { known: 0 }
  })
  await admit(a.db, b.db)
  const c = await makePeer(t, testnet, { ...room, identity: new Identity() })
  await admit(a.db, c.db)
  await waitFor(() => knows(c.db, a) && knows(c.db, b) && knows(a.db, c))
  t.is(a.db.known.length, 1, 'the one met last')
  t.is(b.db.known.length, 0, 'none kept')
})

test('known: a device that lost its seat keeps none, and starts again when the seat comes back', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const room = { topic, key: a.db.key, encryptionKey: a.db.encryptionKey }
  const b = await makePeer(t, testnet, { ...room, identity: new Identity() })
  await admit(a.db, b.db)
  const c = await makePeer(t, testnet, { ...room, identity: new Identity() })
  await admit(a.db, c.db)
  await waitFor(() => knows(c.db, a) && knows(a.db, c) && knows(a.db, b))

  // a reorder takes a seat back, then gives it again
  c.db.bee.emit('unwritable')
  await waitFor(() => c.db.known.length === 0)
  c.db.bee.emit('writable')
  await waitFor(() => knows(c.db, a))
  t.pass('the seat back, it keeps the devices connected')

  await a.db.del('members', b.identity.id)
  await waitFor(() => b.db.known.length === 0)
  await waitFor(async () => !(await b.db.bee.local.getUserData('cero/known')))
  t.pass('nothing left on its writer core')
  t.ok(knows(a.db, b), 'a rotation leaves the list of the others as it is')
})

test('known: a device met over an injected stream is not kept: its key there may be none the network dials', async (t) => {
  const a = await makePeer(t, await makeTestnet(t))
  await a.db.bootstrap({ name: 'a' })
  const room = { key: a.db.key, encryptionKey: a.db.encryptionKey }
  // a network of its own: the stream is the only way between them
  const b = await makePeer(t, await makeTestnet(t), { ...room, identity: new Identity() })
  const [s1, s2] = pair()
  a.network.inject(s1, { isInitiator: true })
  b.network.inject(s2, { isInitiator: false })
  await admit(a.db, b.db)
  await waitFor(() => a.network.wakeup.getSessions(a.db.key)[0]?.peers.length === 1)
  t.alike(a.db.known, [], 'on the channel, and not kept')
  t.alike(b.db.known, [])
})

test('known: a list that changes while the database re-boots throws nothing, and is written at its next change', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const room = { topic, key: a.db.key, encryptionKey: a.db.encryptionKey }
  const b = await makePeer(t, testnet, { ...room, identity: new Identity() })
  await admit(a.db, b.db)
  await waitFor(() => knows(a.db, b))

  // a re-boot holds a bee with no writer core until it is ready
  const bee = a.db.bee
  const booting = { local: null, ready: async () => (booting.local = bee.local) }
  a.db._replica.bee = booting
  t.execution(() => a.db._replica._keep([]))
  a.db._replica.bee = bee
  await waitFor(async () => !(await bee.local.getUserData('cero/known')))
  t.pass('written once the bee is ready')

  // one replaced before it was ready fails the write
  let failed = false
  const replaced = {
    get local() {
      failed = true
      return null
    },
    ready: async () => {}
  }
  a.db._replica.bee = replaced
  a.db._replica._keep([networkKey(b)])
  a.db._replica.bee = bee
  await waitFor(() => failed)
  t.alike(a.errors, [], 'nothing is reported')
  a.db._replica._keep([networkKey(b)])
  await waitFor(async () => await bee.local.getUserData('cero/known'))
  t.pass('the same list is written at its next change')
})

test('known: a mirror is not kept among the devices', async (t) => {
  const testnet = await makeTestnet(t)
  const mirror = await makeBlindPeer(t, testnet)
  const a = await makePeer(t, testnet, { mirrors: [mirror.publicKey] })
  await a.db.bootstrap({ name: 'a' })
  const b = await makePeer(t, testnet, {
    topic: a.topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey,
    identity: new Identity(),
    mirrors: [mirror.publicKey]
  })
  await admit(a.db, b.db)
  await waitForMirrored(a.db)
  await waitFor(() => knows(a.db, b))
  t.is(a.db.known.length, 1, 'the device, not the mirror')
})

// ─── whenWritable / whenReadable ──────────────────────────────────────────

// Two networked databases on the same testnet+key, with DIFFERENT identities.
// A bootstraps and is writable; B opens the same database but is not admitted
// yet, so b.writable === false — the precondition for whenWritable timeout
// and add-writer tests.
async function pairOnTestnet(t, testnet) {
  const idA = new Identity()
  await idA.ready()
  const idB = new Identity()
  await idB.ready()
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { identity: idA, topic })
  await a.db.bootstrap({ name: 'a' })
  const b = await makePeer(t, testnet, {
    identity: idB,
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await waitForConnection(a.network)
  await waitForConnection(b.network)
  return { a, b, idA, idB }
}

test('whenWritable: returns immediately when already writable', async (t) => {
  const { db } = await bootstrapped(t)
  t.ok(db.writable, 'bootstrap left db writable')
  const result = await db.whenWritable({ timeout: 1000 })
  t.is(result, undefined, 'resolves with no value')
})

test('whenWritable: rejects on timeout when never writable', async (t) => {
  const testnet = await makeTestnet(t)
  const { b } = await pairOnTestnet(t, testnet)
  t.absent(b.db.writable, 'b not writable on join')
  const started = Date.now()
  await t.exception.all(() => b.db.whenWritable({ timeout: 300 }), /timed out|whenWritable/i)
  const elapsed = Date.now() - started
  t.ok(elapsed >= 280 && elapsed < 2000, `respected timeout (${elapsed}ms)`)
})

test('whenWritable: rejects on close', async (t) => {
  const testnet = await makeTestnet(t)
  const { b } = await pairOnTestnet(t, testnet)
  t.absent(b.db.writable)
  const promise = b.db.whenWritable({ timeout: 30000 })
  setTimeout(() => b.db.close().catch(() => {}), 50)
  await t.exception.all(() => promise, /closed/i)
})

test('writable: flips once the view holds this device, so a read on the event sees its row', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, b } = await pairOnTestnet(t, testnet)
  const seen = new Promise((resolve) => {
    b.db.once('writable', async () => {
      const { data } = await b.db.get('devices', hid.encode(b.db.writerKey))
      resolve({ writable: b.db.writable, memberId: data?.memberId ?? null })
    })
  })
  await admit(a.db, b.db)
  const { writable, memberId } = await seen
  t.ok(writable, 'writable on the event')
  t.is(memberId, b.identity.id, 'and the device row is there to read')
})

test('whenWritable: resolves when bee becomes writable via add-writer', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, b, idB } = await pairOnTestnet(t, testnet)
  t.absent(b.db.writable, 'b not yet writable')
  await admit(a.db, b.db)
  await b.db.whenWritable({ timeout: 15000 })
  t.ok(b.db.writable, 'b became writable')
})

// ─── onerror hook ─────────────────────────────────────────────────────────

test('a throwing after hook refuses the op', async (t) => {
  const { db } = await bootstrapped(t)
  db.after('put', async () => {
    throw new Error('after-hook boom')
  })
  const err = await db.put('messages', { text: 'hello' }).catch((e) => e)
  t.is(err.code, 'REFUSED')
  t.ok(/after-hook boom/.test(err.message))
  const { data } = await db.get('messages', {})
  t.is(data.length, 0, 'the row never landed')
})

// autobee reports a failed background remap as a warning, never an error: the app hears it through onerror
test('a warning from the store reaches onerror', async (t) => {
  const errors = []
  const { db } = await bootstrapped(t, { onerror: (err) => errors.push(err) })
  const warning = new Error('remap failed')
  db.bee.emit('warning', warning)
  t.alike(errors, [warning])
})

// which databases swarm is ranked by their last update, opening counts as one
test('presence: the last opened or updated database holds the slot', async (t) => {
  const testnet = await makeTestnet(t)
  const { store } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const identity = new Identity()
  await identity.ready()
  const open = async (opts) => {
    const db = new Database({
      store,
      identity,
      spec,
      encryptionKey: Identity.randomBytes(32),
      ...opts
    })
    await db.ready()
    t.teardown(() => db.close().catch(() => {}), { order: 5 })
    return db
  }
  const keys = []
  for (const name of ['a', 'b']) {
    const db = await open({ namespace: name })
    await db.bootstrap({ name })
    keys.push({
      key: db.key,
      keyPair: db.keyPair,
      encryptionKey: db.encryptionKey,
      namespace: name
    })
    await db.close()
  }

  const network = new Network({
    bootstrap: testnet.bootstrap,
    store,
    presence: { active: 1, idle: 0 }
  })
  await network.ready()
  t.teardown(() => network.close().catch(() => {}), { order: 9 })
  const state = (db) => network.state(db.bee.discoveryKey)

  const root = await open({ network, pinned: true })
  const a = await open({ network, ...keys[0] })
  const b = await open({ network, ...keys[1] })
  t.is(state(root), 'pinned', 'the root is pinned')
  await waitFor(() => state(b) === 'autostarted')
  t.is(state(a), 'inactive', 'the last opened holds the one slot')

  await a.put('messages', { text: 'hi' })
  await waitFor(() => state(a) === 'autostarted')
  t.is(state(b), 'inactive', 'a local update ranks a, b slid out')

  a.setActive(false)
  await waitFor(() => state(a) === 'inactive')
  t.is(state(b), 'autostarted', 'released, b took the slot')
  a.setActive(true)
  await waitFor(() => state(a) === 'autostarted')
  t.is(state(root), 'pinned', 'the root never moved')
})

test('presence: a replicated update ranks the database it lands in', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  // x hosts two databases; y opens both but only shared searches
  const x = await makePeer(t, testnet, { identity, topic, namespace: 'shared' })
  await x.db.bootstrap({ name: 'x' })
  const quiet = new Database({
    store: x.store,
    identity,
    network: x.network,
    spec,
    encryptionKey: Identity.randomBytes(32),
    namespace: 'quiet'
  })
  await quiet.ready()
  t.teardown(() => quiet.close().catch(() => {}), { order: 5 })
  await quiet.bootstrap({ name: 'x' })

  const y = await makePeer(t, testnet, {
    identity,
    topic,
    key: x.db.key,
    encryptionKey: x.db.encryptionKey,
    namespace: 'shared',
    presence: { active: 1, idle: 50 }
  })
  await y.db.bootstrap({ recovering: true })
  const yQuiet = new Database({
    store: y.store,
    identity,
    network: y.network,
    spec,
    key: quiet.key,
    encryptionKey: quiet.encryptionKey,
    namespace: 'quiet'
  })
  await yQuiet.ready()
  t.teardown(() => yQuiet.close().catch(() => {}), { order: 5 })
  const state = (db, net) => net.state(db.bee.discoveryKey)
  await waitForConnection(x.network)
  await waitForConnection(y.network)
  // quiet's first sync lands as an update and ranks it: let it, then rank shared by hand
  await waitFor(async () => (await yQuiet.get('members')).data.length > 0)
  y.db.setActive(true)
  await waitFor(() => state(y.db, y.network) === 'autostarted')
  t.is(state(yQuiet, y.network), 'inactive', 'quiet lost its slot to the touch')

  await quiet.put('messages', { text: 'over the shared connection' })
  await waitFor(async () => (await yQuiet.get('messages')).data.length > 0)
  await waitFor(() => state(yQuiet, y.network) === 'autostarted')
  t.pass('the replicated update ranked quiet')
  await waitFor(() => state(y.db, y.network) === 'inactive')
  t.pass('shared slid out')
})

// an action's op has to reach the others whether or not its hooks wrote a row here
test('presence: an action that changes no row ranks its database, as any local write does', async (t) => {
  const testnet = await makeTestnet(t)
  const { store } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const identity = new Identity()
  await identity.ready()
  const open = async (opts) => {
    const db = new Database({
      store,
      identity,
      spec: spec.handles.team,
      encryptionKey: Identity.randomBytes(32),
      ...opts
    })
    await db.ready()
    t.teardown(() => db.close().catch(() => {}), { order: 5 })
    return db
  }
  const rooms = []
  for (const namespace of ['a', 'b']) {
    const db = await open({ namespace })
    await db.bootstrap({ name: namespace })
    const { key, keyPair, encryptionKey } = db
    rooms.push({ key, keyPair, encryptionKey, namespace })
    await db.close()
  }
  const network = new Network({
    bootstrap: testnet.bootstrap,
    store,
    presence: { active: 1, idle: 0 }
  })
  await network.ready()
  t.teardown(() => network.close().catch(() => {}), { order: 9 })
  const state = (db) => network.state(db.bee.discoveryKey)
  const b = await open({ network, ...rooms[1] })
  const a = await open({ network, ...rooms[0] })
  await waitFor(() => state(a) === 'autostarted')
  t.is(state(b), 'inactive', 'a, opened last, holds the one slot')

  // a batch apply refuses, as anyone holding the key can append, ranks nothing
  const { wrap } = await import('../../src/database/envelope.js')
  const refused = spec.handles.team.dispatch.encode('@cero/add-member', forgedMember())
  await b.bee.append(wrap(b.version, refused))
  await b.bee.update()
  t.is(state(b), 'inactive', 'a refused batch leaves b where it was')

  const updates = []
  b.on('update', (touched) => updates.push([...touched]))
  b.after('promote', async () => {})
  await b.call('promote', { memberId: 'm', role: 'admin' })
  t.alike(updates, [], 'its hook wrote nothing, so no watcher is woken')
  await waitFor(() => state(b) === 'autostarted')
  t.pass('and the action ranks b all the same')

  b.setActive(false)
  await waitFor(() => state(b) === 'inactive')
  await b.call('promote', { memberId: 'm', role: 'admin' })
  await waitFor(() => state(b) === 'autostarted')
  t.pass('and brings it back once released, so the op can leave the device')
})

// ─── write-path integrity ─────────────────────────────────────────────────

test('apply: builtin timestamps are deterministic across peers', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const { data: onA } = await a.db.get('devices')
  t.ok(onA.length > 0, 'bootstrap created a devices row')

  // joins after a clock-skew window — its apply of A's history runs later
  await new Promise((r) => setTimeout(r, 150))
  const b = await makePeer(t, testnet, {
    identity: new Identity(),
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await waitForConnection(a.network)
  await waitForConnection(b.network)

  const onB = await waitFor(async () => {
    const { data } = await b.db.get('devices')
    return data.length === onA.length ? data : null
  })

  for (const row of onA) {
    const mirror = onB.find((r) => r.id === row.id)
    t.ok(mirror, `device ${row.id.slice(0, 8)} replicated`)
    t.is(mirror.createdAt, row.createdAt, 'createdAt identical on both peers')
    t.is(mirror.updatedAt, row.updatedAt, 'updatedAt identical on both peers')
  }
})

test('write: a throwing action hook rejects the call and appends nothing (dry-run)', async (t) => {
  const db = await teamDb(t, {
    promote: async ({ row }) => {
      if (row.role === 'boom') throw new Error('role rejected by app')
    }
  })
  const before = db.bee.local.length

  await t.exception(
    db.call('promote', { memberId: 'm', role: 'boom' }),
    /role rejected by app/,
    'the app error surfaces on call'
  )
  t.is(db.bee.local.length, before, 'nothing was appended to the log')

  await db.call('promote', { memberId: 'm', role: 'admin' })
  t.ok(db.bee.local.length > before, 'a valid op still appends')
})

test('write: dry-run state is discarded — only the real apply mutates the view', async (t) => {
  const db = await teamDb(t)
  const { data: row } = await db.put('messages', { text: 'once' })
  const { data: list } = await db.get('messages')
  t.is(list.length, 1, 'exactly one row despite the handler running in dry-run too')
  t.is(list[0].id, row.id)
})

test('apply: claim-path device timestamps are deterministic across peers', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })

  const phone = Identity.randomKeyPair()
  const b = await makePeer(t, testnet, {
    identity: new Identity({ ...identity, device: phone, proof: identity.link(phone.publicKey) }),
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await waitForConnection(a.network)
  await waitForConnection(b.network)
  // another device of the identity claims its seat once it sees the member record
  await waitFor(async () => (await b.db.get('members', identity.id)).data)
  await b.db.claim()

  const id = z32.encode(b.db.writerKey)
  const onB = await waitFor(async () => (await b.db.get('devices', id)).data)
  const onA = await waitFor(async () => (await a.db.get('devices', id)).data)
  t.ok(onB.createdAt > 0, 'claim stamped a real timestamp')
  t.is(onA.createdAt, onB.createdAt, 'claim createdAt identical on both peers')
  t.is(onA.updatedAt, onB.updatedAt, 'claim updatedAt identical on both peers')
  t.alike(onA.key, phone.publicKey, 'the seat carries the device key the chain ends at')
  t.is(onA.name, null, 'and no name: a device names itself after')
})

test('apply: an add-writer without ts falls back to 0 — identical everywhere', async (t) => {
  const { db, identity } = await makeDb(t)
  const writer = db.writerKey

  await db.call('add-writer', {
    master: identity.publicKey,
    writer,
    proof: identity.sign(admission(db.key, writer, writer))
  })

  const { data: row } = await db.get('devices', z32.encode(writer))
  t.ok(row, 'writer admitted')
  t.is(row.createdAt, 0, 'missing ts decodes to the deterministic fallback')
  t.is(row.updatedAt, 0, 'no wall clock involved')
})

test('write: a throwing op anywhere in a tx batch rejects the whole batch', async (t) => {
  const db = await teamDb(t, {
    promote: async ({ row }) => {
      if (row.role === 'boom') throw new Error('batch poison')
    }
  })
  const before = db.bee.local.length

  await t.exception(
    db.tx(async (tx) => {
      await tx.call('promote', { memberId: 'm', role: 'fine' })
      await tx.call('promote', { memberId: 'm', role: 'boom' })
    }),
    /batch poison/,
    'the batch rejects with the app error'
  )
  t.is(db.bee.local.length, before, 'no partial batch was appended')

  await db.call('promote', { memberId: 'm', role: 'fine' })
  t.ok(db.bee.local.length > before, 'the database still accepts valid writes')
})

test('apply: set-device timestamps replicate identically', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()

  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const { data: devices } = await a.db.get('devices')
  const id = devices[0].id

  const b = await makePeer(t, testnet, {
    identity: new Identity(),
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await waitForConnection(a.network)
  await waitForConnection(b.network)
  await waitFor(async () => (await b.db.get('devices', id)).data)

  await a.db.call('set-device', {
    id,
    name: 'renamed',
    isMobile: false,
    updatedAt: Date.now()
  })

  const onB = await waitFor(async () => {
    const { data } = await b.db.get('devices', id)
    return data?.name === 'renamed' ? data : null
  })
  const { data: onA } = await a.db.get('devices', id)
  t.is(onA.name, 'renamed')
  t.is(onA.updatedAt, onB.updatedAt, 'rename updatedAt identical on both peers')
  t.is(onA.createdAt, onB.createdAt, 'createdAt preserved identically')
})

// ─── op-version wire-gate ─────────────────────────────────────────────────

test('envelope: wrap/unwrap round-trips, bytes with no envelope are no op', async (t) => {
  const body = b4a.from([0x01, 0x02, 0x03])

  const wrapped = wrap(7, body)
  t.is(wrapped[0], 0xff, 'sentinel leads')
  const out = unwrap(wrapped)
  t.is(out.version, 7)
  t.alike(out.body, body, 'body intact')

  t.is(unwrap(body), null, 'no sentinel, no op')

  const big = unwrap(wrap(300, body))
  t.is(big.version, 300, 'multi-byte versions round-trip')
})

// the database's version row, null while it holds none
async function versionRow(db) {
  return (await db.view.get(`@${db.ns}/counters`, { name: '_version' }))?.value ?? null
}

// an owner raises the version, as the device of a newer build does
async function raise(db, version) {
  await db.write([['upgrade', { version }]])
  await db.bee.update()
}

// an op on this device's own core, stamped as a build at `version` writes it
async function stamped(db, version, route, value) {
  await db.bee.append(wrap(version, spec.dispatch.encode(`@cero/${route}`, value)))
  await db.bee.update()
}

// the fixture spec as another build of the app
function rebuilt(meta) {
  return { ...spec, meta: { ...spec.meta, ...meta } }
}

// another build whose fields and routes named here came with a later contract
function dated(meta, { types = {}, routes = {} }) {
  const { since } = spec.meta
  const dates = { ...since.types }
  for (const [type, fields] of Object.entries(types)) dates[type] = { ...dates[type], ...fields }
  return rebuilt({ ...meta, since: { routes: { ...since.routes, ...routes }, types: dates } })
}

test('gate: an owner raising the version past this build puts it behind: ops past its contract are skipped, and it does not write', async (t) => {
  const errors = []
  const { db } = await bootstrapped(t, { onerror: (err) => errors.push(err) })
  let behind = 0
  db.on('behind', () => behind++)

  const next = db.version + 1
  await raise(db, next)
  t.is(db.behind, next, 'behind the version')
  t.is(behind, 1, 'behind emitted')

  const id = genId()
  await stamped(db, next, 'add-messages', { id, text: 'from the next build' })
  t.absent((await db.get('messages', id)).data, 'an op past this build is skipped')
  await waitFor(async () => (await marker(db, 'cero/skipped')) === next)
  t.pass('and recorded')
  t.is(errors.length, 0, 'skipping is no error')
  t.is(behind, 1, 'behind is not emitted again')

  const err = await db.put('messages', { text: 'present' }).catch((e) => e)
  t.is(err?.code, 'BEHIND', 'and this device does not write until it updates')
})

test('gate: an op with no envelope is skipped, and the ones after it apply', async (t) => {
  const { db } = await bootstrapped(t)
  const id = genId()
  const encoded = spec.dispatch.encode('@cero/add-messages', { id, text: 'bare' })
  await db.bee.append(encoded)
  await db.bee.update()
  t.is((await db.get('messages', id)).data, null, 'bare bytes are no op')
  const { data: row } = await db.put('messages', { text: 'enveloped' })
  t.ok((await db.get('messages', row.id)).data, 'the next op applies')
})

test('gate: an envelope cut short is skipped and reported, and the database stays open', async (t) => {
  const errors = []
  const { db } = await bootstrapped(t, { onerror: (err) => errors.push(err) })
  await db.bee.append(b4a.from([0xff]))
  await db.bee.update()
  t.absent(db.bee.closing || db.bee.closed, 'the bee survived the cut envelope')
  t.ok(errors.length > 0, 'the skip was reported')
  const { data: row } = await db.put('messages', { text: 'after' })
  t.ok((await db.get('messages', row.id)).data, 'the next op applies')
})

test('gate: enveloped ops replicate and apply across peers', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const { data: row } = await a.db.put('messages', { text: 'wire' })

  const b = await makePeer(t, testnet, {
    identity: new Identity(),
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await waitForConnection(a.network)
  await waitForConnection(b.network)
  const onB = await waitFor(async () => (await b.db.get('messages', row.id)).data)
  t.is(onB.text, 'wire', 'enveloped op applied on the peer')
})

test('gate: behind is read from the view, so it survives reopen', async (t) => {
  const { db, store, identity } = await bootstrapped(t)
  const future = db.version + 5
  await raise(db, future)
  t.is(db.behind, future)

  const { key, keyPair, encryptionKey } = db
  await db.close()

  const again = new Database({ store, identity, spec, key, keyPair, encryptionKey })
  await again.ready()
  t.teardown(() => again.close().catch(() => {}), { order: 4 })
  t.is(again.behind, future, 'behind as the view says')
  const err = await again.put('messages', { text: 'x' }).catch((e) => e)
  t.is(err?.code, 'BEHIND', 'and so is the freeze')
})

test('gate: a behind marker kept on the core is dropped at open', async (t) => {
  const { db, store, identity } = await bootstrapped(t)
  await db.bee.local.setUserData('cero/behind', c.encode(c.uint, db.version + 1))
  const { key, keyPair, encryptionKey } = db
  await db.close()

  const again = new Database({ store, identity, spec, key, keyPair, encryptionKey })
  await again.ready()
  t.teardown(() => again.close().catch(() => {}), { order: 4 })
  t.is(await marker(again, 'cero/behind'), null, 'the marker is gone')
  t.is(again.behind, null, 'not behind')
  const { data: row } = await again.put('messages', { text: 'x' })
  t.ok((await again.get('messages', row.id)).data, 'and it writes')
})

test('gate: upgrading past skipped ops rebuilds the view and applies them', async (t) => {
  const { db, store, identity } = await bootstrapped(t)
  const { data: present } = await db.put('messages', { text: 'present' })
  const future = db.version + 1
  await raise(db, future)
  const futureId = genId()
  await stamped(db, future, 'add-messages', { id: futureId, text: 'future' })
  t.absent((await db.get('messages', futureId)).data, 'not applied before the update')

  const { key, keyPair, encryptionKey } = db
  await db.close()

  const upgraded = rebuilt({ version: future })
  const again = new Database({ store, identity, spec: upgraded, key, keyPair, encryptionKey })
  await again.ready()
  t.teardown(() => again.close().catch(() => {}), { order: 4 })

  t.is(again.behind, null, 'current')
  t.ok((await again.get('messages', futureId)).data, 'skipped op applied after the update')
  t.ok(
    (await again.get('messages', present.id)).data,
    'previously-applied rows survived the rebuild'
  )
  const { data: after } = await again.put('messages', { text: 'after' })
  t.ok((await again.get('messages', after.id)).data, 'and the device writes again')
})

// a device holding what a member wrote after its own last write: nothing in its core names those
// writes, and with the member gone no peer announces them
async function unnamed(t) {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const room = { topic, key: a.db.key, encryptionKey: a.db.encryptionKey }
  const b = await makePeer(t, testnet, { ...room, identity: new Identity() })
  await admit(a.db, b.db)
  await waitFor(() => b.db.writable)
  for (let i = 0; i < 5; i++) await b.db.put('messages', { text: `b.${i}` })
  await waitFor(async () => (await messages(a.db)) === 5)
  await offline(b)
  return a
}

test('gate: opened on another build with no peer in reach, a device holds what the others wrote as it opens', async (t) => {
  const a = await unnamed(t)
  const { key, keyPair, encryptionKey } = a.db
  await offline(a)
  const build = rebuilt({ rules: (spec.meta.rules || 1) + 1 })
  const { store, identity } = a
  const again = new Database({ store, identity, spec: build, key, keyPair, encryptionKey })
  await again.ready()
  t.teardown(() => again.close().catch(() => {}), { order: 4 })
  t.is(await messages(again), 5, 'every row it held before')
})

test('gate: a landed view applied again with no peer in reach holds what the others wrote once it is', async (t) => {
  const { db } = await unnamed(t)
  const seen = new Set()
  // a writer still open here may wake the new bee in time: each time has to find the rows
  for (let i = 0; i < 8; i++) {
    db.version += 1
    db._replica._onmove()
    await db._replica.rebuilding
    seen.add(await messages(db))
  }
  t.alike([...seen], [5], 'every row it held before')
})

// what a marker in the local core holds
async function marker(db, name) {
  const value = await db.bee.local.getUserData(name)
  return value ? c.decode(c.uint, value) : null
}

// runs `fn` once the database's first boot is over, where an op applied during it leaves its markers
function afterFirstBoot(db, fn) {
  const boot = db._replica._boot.bind(db._replica)
  let first = true
  db._replica._boot = async () => {
    await boot()
    if (!first) return
    first = false
    await fn()
  }
}

test('gate: an update applies what it skipped, though an op past it is skipped as the database opens', async (t) => {
  const { db, store, identity } = await bootstrapped(t)
  const next = db.version + 1
  await raise(db, next + 1)
  const id = genId()
  await stamped(db, next, 'add-messages', { id, text: 'next' })
  t.absent((await db.get('messages', id)).data, 'skipped on this build')
  const { key, keyPair, encryptionKey } = db
  await db.close()

  const updated = rebuilt({ version: next })
  const again = new Database({ store, identity, spec: updated, key, keyPair, encryptionKey })
  t.teardown(() => again.close().catch(() => {}), { order: 4 })
  // an op one version further is skipped during the boot, and its marker is stored
  afterFirstBoot(again, async () => {
    again._replica.skip(next + 1)
    await waitFor(
      async () =>
        again._replica._skipped === next || (await marker(again, 'cero/skipped')) === next + 1
    )
  })
  await again.ready()
  t.ok((await again.get('messages', id)).data, 'the write this build can apply is applied')
})

test('gate: an upgrade applied as the database opens holds it back all the same', async (t) => {
  const { db, store, identity } = await bootstrapped(t)
  const { key, keyPair, encryptionKey } = db
  const future = db.version + 1
  await db.close()

  const again = new Database({ store, identity, spec, key, keyPair, encryptionKey })
  t.teardown(() => again.close().catch(() => {}), { order: 4 })
  afterFirstBoot(again, () => stamped(again, again.version, 'upgrade', { version: future }))
  await again.ready()
  t.is(again.behind, future, 'behind from this open on')
  const err = await again.put('messages', { text: 'stale' }).catch((e) => e)
  t.is(err?.code, 'BEHIND', 'and it does not write')
})

test('gate: a marker still on its way to the store when a rebuild begins costs nothing: the rebuild runs, and nothing is reported', async (t) => {
  const { db, store, identity } = await bootstrapped(t)
  const next = db.version + 1
  await raise(db, next)
  const id = genId()
  await stamped(db, next, 'add-messages', { id, text: 'next' })
  const { key, keyPair, encryptionKey } = db
  await db.close()

  const errors = []
  const again = new Database({
    store,
    identity,
    spec: rebuilt({ version: next }),
    key,
    keyPair,
    encryptionKey,
    onerror: (err) => errors.push(err)
  })
  t.teardown(() => again.close().catch(() => {}), { order: 4 })
  // an op one version further is skipped during the boot: its marker is not stored yet when the
  // open decides to rebuild
  afterFirstBoot(again, () => again._replica.skip(next + 1))
  await again.ready()
  t.alike(
    errors.map((e) => e.message),
    [],
    'nothing reported'
  )
  t.ok((await again.get('messages', id)).data, 'and the write this build can apply is applied')
})

// runs `fn` once the stored record of what a database applied is wiped, where a batch its bee applied would
// store it again and cancel the rebuild
function onWipe(t, fn) {
  const set = Hypercore.prototype.setUserData
  let first = true
  Hypercore.prototype.setUserData = async function (name, value) {
    await set.call(this, name, value)
    if (!first || name !== 'autobee/head' || value !== null) return
    first = false
    await fn()
  }
  t.teardown(() => (Hypercore.prototype.setUserData = set))
}

// an op from a peer, landing in a database whose bee is still open
async function lands(db, version) {
  if (db.bee.closing || db.bee.closed) return false
  await stamped(db, version, 'add-messages', { id: genId(), text: 'late' })
  return true
}

test('gate: an op that lands as an update rebuilds the view does not cancel the rebuild', async (t) => {
  const { db, store, identity } = await bootstrapped(t)
  const next = db.version + 1
  await raise(db, next)
  const id = genId()
  await stamped(db, next, 'add-messages', { id, text: 'next' })
  t.absent((await db.get('messages', id)).data, 'skipped on this build')
  const { key, keyPair, encryptionKey } = db
  await db.close()

  const updated = rebuilt({ version: next })
  const again = new Database({ store, identity, spec: updated, key, keyPair, encryptionKey })
  t.teardown(() => again.close().catch(() => {}), { order: 4 })
  let landed = null
  onWipe(t, async () => (landed = await lands(again, next)))
  await again.ready()
  t.is(landed, false, 'nothing lands once the record is wiped: its bee is closed')
  t.ok((await again.get('messages', id)).data, 'and the skipped write is applied')
})

test('gate: an op that lands as newer rules rebuild the view does not cancel the rebuild', async (t) => {
  const { db, store, identity } = await bootstrapped(t)
  const { data: row } = await db.put('messages', { text: 'old' })
  const { key, keyPair, encryptionKey } = db
  await db.close()

  const meta = { ...spec.meta, rules: spec.meta.rules + 1 }
  const again = new Database({
    store,
    identity,
    spec: { ...spec, meta },
    key,
    keyPair,
    encryptionKey
  })
  t.teardown(() => again.close().catch(() => {}), { order: 4 })
  const seen = []
  again.after('put', (ctx) => void (ctx.name === 'messages' && seen.push(ctx.row.id)))
  let landed = null
  onWipe(t, async () => (landed = await lands(again, again.version)))
  await again.ready()
  t.is(landed, false, 'nothing lands once the record is wiped')
  t.ok(seen.includes(row.id), 'and the old row is applied again under the new rules')
})

test('gate: a rebuild cut short before the applied log was wiped is done at the next open', async (t) => {
  const { db, store, identity } = await bootstrapped(t)
  const { data: row } = await db.put('messages', { text: 'old' })
  const { key, keyPair, encryptionKey } = db
  await db.close()

  // the ids of the messages a hook saw while the database opened under newer rules, and how the open ended
  const meta = { ...spec.meta, rules: spec.meta.rules + 1 }
  const open = async (cut) => {
    const seen = []
    const again = new Database({
      store,
      identity,
      spec: { ...spec, meta },
      key,
      keyPair,
      encryptionKey
    })
    again.after('put', (ctx) => void (ctx.name === 'messages' && seen.push(ctx.row.id)))
    // the device dies as the rebuild is about to wipe the applied log
    const set = Hypercore.prototype.setUserData
    if (cut) {
      Hypercore.prototype.setUserData = async function (name, value) {
        if (name === 'autobee/head' && value === null) throw new Error('power cut')
        return set.call(this, name, value)
      }
    }
    const err = await again.ready().then(
      () => null,
      (e) => e
    )
    Hypercore.prototype.setUserData = set
    await again.close().catch(() => {})
    return { seen, err }
  }
  const first = await open(true)
  t.is(first.err?.message, 'power cut', 'the first open under the new rules dies before the wipe')
  t.alike((await open(false)).seen, [row.id], 'the next one applies the log again')
  t.alike((await open(false)).seen, [], 'and only that once')
})

test('gate: a view applied under older rules applies its log again, once', async (t) => {
  const { db, store, identity } = await bootstrapped(t)
  const { data: row } = await db.put('messages', { text: 'old' })
  const { key, keyPair, encryptionKey } = db
  await db.close()

  // the ids of the messages a hook saw while the database opened under these rules
  const open = async (rules) => {
    const seen = []
    const meta = { ...spec.meta, rules }
    const again = new Database({
      store,
      identity,
      spec: { ...spec, meta },
      key,
      keyPair,
      encryptionKey
    })
    again.after('put', (ctx) => void (ctx.name === 'messages' && seen.push(ctx.row.id)))
    await again.ready()
    await again.close()
    return seen
  }
  const rules = spec.meta.rules
  t.ok(rules > 0, 'the build stamps its rules')
  t.alike(await open(rules), [], 'the same rules apply nothing again')
  t.alike(await open(rules + 1), [row.id], 'newer rules apply the old write again')
  t.alike(await open(rules + 1), [], 'and only the first time')
})

test('gate: a device whose contract rose applies its log again, once', async (t) => {
  const { db, store, identity } = await bootstrapped(t)
  const { data: row } = await db.put('messages', { text: 'old' })
  const { key, keyPair, encryptionKey } = db
  await db.close()

  // the ids of the messages a hook saw while the database opened on a build at this contract
  const open = async (version) => {
    const seen = []
    const again = new Database({
      store,
      identity,
      spec: rebuilt({ version }),
      key,
      keyPair,
      encryptionKey
    })
    again.after('put', (ctx) => void (ctx.name === 'messages' && seen.push(ctx.row.id)))
    await again.ready()
    await again.close()
    return seen
  }
  const version = spec.meta.version
  t.alike(await open(version), [], 'the same contract applies nothing again')
  t.alike(await open(version + 1), [row.id], 'a raised one applies the old write again')
  t.alike(await open(version + 1), [], 'and only the first time')
})

// the build that applied a database's view, as the view holds it
async function built(db) {
  const names = ['_db', '_rules', '_contract', '_skipped']
  const rows = await Promise.all(names.map((name) => db.view.get(`@${db.ns}/counters`, { name })))
  return rows.map((row) => row?.value ?? null)
}

test('gate: the view carries the build that applied it, and what it skipped', async (t) => {
  const { db } = await bootstrapped(t)
  const { db: definition } = spec.database.versions
  t.alike(
    await built(db),
    [definition, db.rules, db.version, 0],
    'its database, rules and contract'
  )

  const next = db.version + 1
  await raise(db, next)
  await stamped(db, next, 'add-messages', { id: genId(), text: 'from the next build' })
  t.alike(
    await built(db),
    [definition, db.rules, db.version, next],
    'and the lowest version it skipped'
  )
})

// a device on one build away while an admin's device on another writes, through a hook that
// build has and this one does not: the owner gone, it is about to land on that admin's view
async function away(
  t,
  { mine = rebuilt({ version: spec.meta.version + 1 }), theirs = spec, rotations = 0 } = {}
) {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic, spec: mine })
  await a.db.bootstrap({ name: 'a' })
  const room = { topic, key: a.db.key, encryptionKey: a.db.encryptionKey }
  const b = await makePeer(t, testnet, { ...room, spec: mine, identity: new Identity() })
  await admit(a.db, b.db)
  const after = {
    put: (ctx) => ctx.name === 'messages' && ctx.put('records', { text: 'hooked' })
  }
  const c = await makePeer(t, testnet, {
    ...room,
    spec: theirs,
    after,
    identity: new Identity()
  })
  await admit(a.db, c.db, 'admin')
  await waitFor(() => b.db.writable && c.db.writable)
  for (let i = 0; i < rotations; i++) await c.db.rotate()
  await waitFor(async () => (await b.db.getStatus()).epoch === rotations)
  await b.network.suspend()

  for (let i = 0; i < 100; i++) {
    await c.db.tx(async (tx) => {
      for (let j = 0; j < 3; j++) await tx.put('messages', { text: `${i}.${j}` })
    })
  }
  await waitFor(async () => (await messages(a.db)) === 300, { timeout: 30000 })
  const applied = await rows(a.db)
  t.is((await c.db.get('records')).data.length, 300, "the other build's hook wrote its rows")
  await offline(a)
  return { b, c, mine, applied }
}

// once it found the other build's view foreign: it lands on none and applies the writes with the bee it has
async function unlanded(t, db, total, { applied, epoch } = {}) {
  let found = 0
  const foreign = db._replica._foreign.bind(db._replica)
  db._replica._foreign = async (view) => (await foreign(view)) && ++found > 0
  await db.ready()
  const bee = db.bee
  await waitFor(() => found > 0, { timeout: 30000 })
  await waitFor(async () => (await messages(db)) === total, { timeout: 30000 })
  t.is(bee.stats.fastForwards, 0, 'it lands on no view the other build applied')
  t.ok(db.bee === bee, 'and applies the writes itself, with no log applied again')
  if (applied) t.alike(await rows(db), applied, 'with the rows of the device that applied the log')
  if (epoch) t.is((await db.getStatus()).epoch, epoch, 'at the epoch the room is at')
}

const messages = async (db) => (await db.get('messages')).data.length

// what a database holds, by ref and id
async function rows(db) {
  const ids = []
  for (const name of ['messages', 'records']) {
    for (const row of (await db.get(name)).data) ids.push(`${name}/${row.id}`)
  }
  return ids.sort()
}

test('gate: a device never lands on a view another build applied, at this open or the next: it applies the writes itself', async (t) => {
  // a room with a long key history
  const { b, c, mine, applied } = await away(t, { rotations: 40 })
  const { epoch } = await c.db.getStatus()
  const resumed = b.network.resume()
  await unlanded(t, b.db, 300, { applied, epoch })
  await resumed
  const { key, keyPair, encryptionKey } = b.db
  await b.db.close()
  // closed while the admin writes past the gap a fast-forward takes: the head it would land on stays ahead of it
  for (let i = 0; i < 30; i++) await c.db.put('messages', { text: `after.${i}` })
  const { store, identity, network } = b
  const again = new Database({ store, identity, network, spec: mine, key, keyPair, encryptionKey })
  t.teardown(() => again.close().catch(() => {}), { order: 4 })
  await unlanded(t, again, 330, { epoch })
})

test('gate: ops skipped while nothing else had applied are applied once this build reaches them', async (t) => {
  const { store } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const identity = new Identity()
  await identity.ready()
  const first = new Database({ store, identity, spec, encryptionKey: Identity.randomBytes(32) })
  await first.ready()
  const { key, keyPair, encryptionKey, version } = first
  // every op this device saw was too new: its view is empty and says nothing of the build that applied it
  await first.bee.local.setUserData('cero/skipped', c.encode(c.uint, version))
  await first.close()

  const again = new Database({ store, identity, spec, key, keyPair, encryptionKey })
  await again.ready()
  t.teardown(() => again.close().catch(() => {}))
  t.is(again._replica._skipped, null, 'the log is applied again')
  t.is(await marker(again, 'cero/skipped'), null, 'and nothing is left marked')
})

test('gate: a read while a landed view is applied again waits for it, and never sees a row missing', async (t) => {
  const { store } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const identity = new Identity()
  await identity.ready()
  const db = new Database({ store, identity, spec, encryptionKey: Identity.randomBytes(32) })
  await db.ready()
  t.teardown(() => db.close().catch(() => {}))
  await db.bootstrap({ name: 'a' })
  await db.set('profile', { name: 'kept' })
  // a landing on a view another build applied: the log is applied again from an empty view
  db.version += 1
  db._replica._onmove()
  let rebuilt = false
  db._replica.rebuilding.then(() => (rebuilt = true))
  const seen = new Set()
  while (!rebuilt) {
    seen.add((await db.get('profile')).data?.name ?? null)
    await new Promise((resolve) => setImmediate(resolve))
  }
  t.alike([...seen], ['kept'], 'every read in between found the row')
})

test('gate: a status read while the log is applied again waits for it, and reads the version the view holds', async (t) => {
  const { db } = await bootstrapped(t, { spec: rebuilt({ version: 2, target: 2 }) })
  await raise(db, 2)
  // a landing on a view another build applied: the log is applied again from an empty view
  db.version += 1
  db._replica._onmove()
  let done = false
  db._replica.rebuilding.then(() => (done = true))
  const seen = new Set()
  while (!done) {
    seen.add((await db.getStatus()).version)
    await new Promise((resolve) => setImmediate(resolve))
  }
  t.alike([...seen], [2], 'every status in between read it')
})

test('gate: a view of the same contract under other rules is not landed on either', async (t) => {
  const { b, applied } = await away(t, {
    mine: spec,
    theirs: rebuilt({ rules: (spec.meta.rules || 1) + 1 })
  })
  const resumed = b.network.resume()
  await unlanded(t, b.db, 300, { applied })
  await resumed
})

test('gate: writes in flight as a landing is checked are all saved', async (t) => {
  const { db } = await bootstrapped(t)
  const writes = []
  for (let i = 0; i < 20; i++) {
    for (let j = 0; j < 5; j++) writes.push(db.put('messages', { text: `${i}.${j}` }))
    // a view another build applied, as one a fast-forward lands on
    db.version += 1
    db._replica._onmove()
    await db._replica.rebuilding
  }
  const failed = (await Promise.allSettled(writes)).filter((r) => r.status === 'rejected')
  t.alike(
    failed.map((r) => r.reason.message),
    [],
    'none fails'
  )
  t.is(await messages(db), 100, 'and every one is kept')
})

test('gate: two landings checked back to back apply the log again once', async (t) => {
  const errors = []
  const { db } = await bootstrapped(t, { onerror: (err) => errors.push(err) })
  const bee = db.bee
  let boots = 0
  const boot = db._replica._boot
  db._replica._boot = (...args) => (boots++, boot.apply(db._replica, args))
  db.version += 1
  db._replica._onmove()
  db._replica._onmove()
  await waitFor(() => db.bee !== bee && !db._replica.rebuilding)
  t.alike(errors, [], 'nothing reported')
  t.is(boots, 1, 'one rebuild')
  t.ok(db.bee.opened && !db.bee.closing, 'and its bee open')
})

test('gate: a write made as the log is applied again waits for it', async (t) => {
  const { db } = await bootstrapped(t)
  const { data: row } = await db.put('messages', { text: 'gone' })
  // made once the bee that held the view closed, before the next one opens
  const deleting = new Promise((resolve) =>
    db.bee.once('close', () => resolve(db.del('messages', row.id)))
  )
  // a view another build applied, as one a fast-forward lands on
  db.version += 1
  await db._replica._onmove()
  await deleting
  t.absent((await db.get('messages', row.id)).data, 'it lands on the view applied again')
})

test('gate: a database closed as it applies its log again leaves no bee open, and reports nothing', async (t) => {
  const errors = []
  const { db } = await bootstrapped(t, { onerror: (err) => errors.push(err) })
  // closed once the bee that held the view closed, before the next one opens
  const closing = new Promise((resolve) => db.bee.once('close', () => resolve(db.close())))
  db.version += 1
  await db._replica._onmove()
  const rebuilding = db._replica.rebuilding
  await closing
  await rebuilding
  t.is(db.bee, null, 'no bee open')
  t.alike(errors, [], 'nothing reported')
})

test('gate: a database rebuilt past skipped ops still leaves its topic on close', async (t) => {
  const testnet = await makeTestnet(t)
  const { db, store, identity, network } = await makePeer(t, testnet)
  await db.bootstrap({ name: 'a' })

  const future = db.version + 1
  await raise(db, future)
  await stamped(db, future, 'add-messages', { id: genId(), text: 'future' })
  t.is(db.behind, future, 'behind')

  const { key, keyPair, encryptionKey, discoveryKey } = db
  await db.close()

  const again = new Database({
    store,
    identity,
    network,
    spec: rebuilt({ version: future }),
    key,
    keyPair,
    encryptionKey
  })
  await again.ready()
  t.teardown(() => again.close().catch(() => {}), { order: 4 })
  t.is(again.behind, null, 'rebuilt')
  t.not(network.state(discoveryKey), null, 'on its topic while open')

  await again.close()
  t.is(network.state(discoveryKey), null, 'off its topic once closed')
})

// two peers on one database: a its owner, b a member who writes
async function members(t) {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const b = await makePeer(t, testnet, { topic, key: a.db.key, encryptionKey: a.db.encryptionKey })
  await waitForConnection(a.network)
  await waitForConnection(b.network)
  await admit(a.db, b.db)
  await waitFor(() => b.db.writable)
  return { a, b }
}

test("version: a member's far-future stamp is an ordinary op, and nobody is behind", async (t) => {
  const { a, b } = await members(t)
  const id = genId()
  await stamped(b.db, 2 ** 40, 'add-messages', { id, text: 'far' })
  const row = await waitFor(async () => (await a.db.get('messages', id)).data)
  t.is(row.text, 'far', 'applied at the version')
  t.is(a.db.behind, null, 'the owner is not behind')
  t.is(b.db.behind, null, 'nor is the member')
  const { data: put } = await a.db.put('messages', { text: 'after' })
  t.ok(put, 'and the owner writes')
})

test("version: an owner's upgrade raises it, a member's is refused", async (t) => {
  const { a, b } = await members(t)
  t.is(await versionRow(a.db), null, 'a database at its start holds no row')

  const err = await b.db.write([['upgrade', { version: 5 }]]).catch((e) => e)
  t.is(err?.rule, 'upgrade', "a member's upgrade is refused before it reaches the log")
  // as a modified app would append it, past the dry run
  await stamped(b.db, b.db.version, 'upgrade', { version: 5 })
  await waitFor(() => a.errors.some((e) => e.rule === 'upgrade'))
  t.is(await versionRow(a.db), null, 'and at apply')
  t.is(a.db.behind, null, 'nobody is behind')

  const next = a.db.version + 1
  await raise(a.db, next)
  await waitFor(async () => (await versionRow(b.db)) === next)
  t.is(a.db.behind, next, "the owner's raise moves it")
  await waitFor(() => b.db.behind === next)
  t.pass('on every device')
})

test('version: two owners end at the higher of their raises', async (t) => {
  const { a, b } = await members(t)
  await a.db.set('members', { id: b.identity.id, role: 'owner' })
  await waitFor(async () => (await b.db.get('members', b.identity.id)).data?.role === 'owner')

  await Promise.all([
    stamped(a.db, a.db.version, 'upgrade', { version: 3 }),
    stamped(b.db, b.db.version, 'upgrade', { version: 2 })
  ])
  const both = async (v) => (await versionRow(a.db)) === v && (await versionRow(b.db)) === v
  await waitFor(() => both(3))
  await stamped(b.db, b.db.version, 'upgrade', { version: 2 })
  // an op after it says a applied it
  const id = genId()
  await stamped(b.db, b.db.version, 'add-messages', { id, text: 'after' })
  await waitFor(async () => (await a.db.get('messages', id)).data)
  t.ok(await both(3), 'a lower raise after it changes nothing')
  t.absent(
    [...a.errors, ...b.errors].find((e) => e.rule === 'upgrade'),
    'and is no error'
  )
})

test("version: a member's device and an owner's not seated yet leave it", async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const next = a.db.version + 1
  const room = {
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey,
    spec: rebuilt({ version: next, target: next })
  }
  // a member on the newer build, and a device of the owner on it not seated yet
  const b = await makePeer(t, testnet, room)
  const c = await makePeer(t, testnet, { ...room, identity: a.identity })
  await waitForConnection(a.network)
  await admit(a.db, b.db)
  await waitFor(() => b.db.writable)
  await waitFor(async () => (await c.db.get('members', a.identity.id)).data)

  const checked = (db) => {
    const state = { runs: 0 }
    const raise = db._raise.bind(db)
    db._raise = () => raise().finally(() => state.runs++)
    return state
  }
  const onB = checked(b.db)
  const onC = checked(c.db)
  const { data: row } = await a.db.put('messages', { text: 'an update everywhere' })
  await waitFor(async () => (await c.db.get('messages', row.id)).data)
  await waitFor(() => onB.runs > 0 && onC.runs > 0)
  t.is(await versionRow(a.db), null, 'nothing raised it')
  t.absent(
    [...b.errors, ...c.errors].find((e) => e.rule === 'upgrade' || e.code === 'NOT_WRITABLE'),
    'and neither tried'
  )
})

test("version: an admin's upgrade raises it", async (t) => {
  const { a, b } = await members(t)
  await a.db.set('members', { id: b.identity.id, role: 'admin' })
  await waitFor(async () => (await b.db.get('members', b.identity.id)).data?.role === 'admin')

  const next = b.db.version + 1
  await raise(b.db, next)
  await waitFor(async () => (await versionRow(a.db)) === next)
  t.pass("the owner's device applied it")
  t.absent(
    [...a.errors, ...b.errors].find((e) => e.rule === 'upgrade'),
    'and it is no error'
  )
})

test("version: an admin's device on a newer build raises it", async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const next = a.db.version + 1
  const b = await makePeer(t, testnet, {
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey,
    spec: rebuilt({ version: next, target: next })
  })
  await waitForConnection(a.network)
  await admit(a.db, b.db)
  await waitFor(() => b.db.writable)
  t.is(await versionRow(a.db), null, 'as a member it leaves the version alone')

  // the owner's device is on the older build: the room moves without it
  await a.db.set('members', { id: b.identity.id, role: 'admin' })
  await waitFor(async () => (await versionRow(a.db)) === next)
  t.is(a.db.behind, next, 'and the older build is behind until it updates')
})

test('version: a raise that did not hold, as one a reorder voids, is written again after the next apply', async (t) => {
  const { db, store, identity } = await bootstrapped(t)
  const { key, keyPair, encryptionKey } = db
  await db.close()

  const next = db.version + 1
  const again = new Database({
    store,
    identity,
    spec: rebuilt({ version: next, target: next }),
    key,
    keyPair,
    encryptionKey
  })
  t.teardown(() => again.close().catch(() => {}), { order: 4 })
  const write = again.write.bind(again)
  let raises = 0
  again.write = async (ops) => {
    if (ops[0][0] !== 'upgrade') return write(ops)
    // the first is lost, as a raise a reorder voids is
    if (raises++ > 0) return write(ops)
  }
  await again.ready()
  await waitFor(() => raises === 1)
  t.is(await versionRow(again), null, 'the first raise did not hold')

  // a write here would carry the raise in its own batch
  await stamped(again, db.version, 'add-messages', { id: genId(), text: 'the next apply' })
  await waitFor(async () => (await versionRow(again)) === next)
  t.is(raises, 2, 'the owner raised again')
})

test('version: a late op stamped below the version leaves newer fields as stored, for a put, a set, a single and a row that does not exist', async (t) => {
  const s = dated(
    { version: 2, target: 2 },
    { types: { '@cero/messages': { attachment: 2 }, '@cero/profile': { avatar: 2 } } }
  )
  const { db } = await bootstrapped(t, { spec: s })
  t.is(await versionRow(db), 2, 'genesis wrote the version its build asks for')
  const kept = b4a.from('kept')
  const lost = b4a.from('lost')
  const { data: row } = await db.put('messages', { text: 'now', attachment: kept })
  await db.set('profile', { name: 'now', avatar: kept })
  const seen = []
  db.before('put', (ctx) => void (ctx.name === 'messages' && seen.push(ctx.row.attachment)))

  // a device on the build before, its ops stamped 1, syncs late
  await stamped(db, 1, 'add-messages', { ...row, text: 'late put', attachment: lost })
  let now = (await db.get('messages', row.id)).data
  t.is(now.text, 'late put', 'a put lands')
  t.alike(now.attachment, kept, 'and leaves the newer field as stored')
  t.alike(seen, [kept], 'which the hooks saw too')

  await stamped(db, 1, 'set-messages', { id: row.id, text: 'late set', attachment: lost })
  now = (await db.get('messages', row.id)).data
  t.is(now.text, 'late set', 'a set lands')
  t.alike(now.attachment, kept, 'and leaves it as stored')

  await stamped(db, 1, 'set-profile', { name: 'late', avatar: lost })
  const profile = (await db.get('profile')).data
  t.is(profile.name, 'late', 'a single lands')
  t.alike(profile.avatar, kept, 'and leaves it as stored')

  const id = genId()
  await stamped(db, 1, 'add-messages', { id, text: 'new', attachment: lost })
  const fresh = (await db.get('messages', id)).data
  t.is(fresh.text, 'new', 'a row that did not exist lands')
  t.is(fresh.attachment, null, 'without the field its op could not name')
})

test('version: an op on a route newer than its stamp refuses its batch, on a newer build and on one that does not know the route', async (t) => {
  const errors = []
  const s = dated({ version: 2, target: 2 }, { routes: { '@cero/add-tasks': 2 } })
  const { db } = await bootstrapped(t, { spec: s, onerror: (err) => errors.push(err) })
  const refused = () => errors.filter((e) => e.rule === 'route').length

  const beside = genId()
  await db.bee.append([
    wrap(1, spec.dispatch.encode('@cero/add-messages', { id: beside, text: 'beside it' })),
    wrap(1, spec.dispatch.encode('@cero/add-tasks', { id: genId(), title: 'too new' }))
  ])
  await db.bee.update()
  t.absent((await db.get('messages', beside)).data, 'the batch is refused whole')
  t.is(refused(), 1, 'as a refusal')

  // a route id past every one this build has, as an older build sees a newer route
  const unknown = b4a.concat([c.encode(c.uint, 1000), c.encode(c.uint, 0)])
  const other = genId()
  await db.bee.append([
    wrap(1, spec.dispatch.encode('@cero/add-messages', { id: other, text: 'beside it' })),
    wrap(1, unknown)
  ])
  await db.bee.update()
  t.absent((await db.get('messages', other)).data, 'refused whole there too')
  t.is(refused(), 2, 'as a refusal')
  const { data: row } = await db.put('messages', { text: 'after' })
  t.ok((await db.get('messages', row.id)).data, 'and the next batch applies')
})

// an app that shipped before its spec kept a history, rebuilt here: the upgrade op is dated past its start
test('version: the upgrade op is named at every version, so a rebuilt app that shipped raises its databases', async (t) => {
  const s = dated(
    { version: 2, start: 1, target: 2 },
    { routes: { '@cero/upgrade': 2 }, types: { '@cero/upgrade': { version: 2 } } }
  )
  const { db } = await bootstrapped(t, { spec: s })
  t.is(await versionRow(db), 2, 'a new database starts at the target')

  const shipped = await bootstrapped(t)
  const { key, keyPair, encryptionKey } = shipped.db
  await shipped.db.close()
  const again = new Database({
    store: shipped.store,
    identity: shipped.identity,
    spec: s,
    key,
    keyPair,
    encryptionKey
  })
  await again.ready()
  t.teardown(() => again.close().catch(() => {}), { order: 4 })
  await waitFor(async () => (await versionRow(again)) === 2)
  t.pass('and one at its start is raised to it')
})

test('version: a database with no row is at its start', async (t) => {
  const s = dated(
    { version: 3, start: 2, target: 2 },
    { types: { '@cero/messages': { attachment: 3 } } }
  )
  const { db } = await bootstrapped(t, { spec: s })
  t.is(await versionRow(db), null, 'genesis at the start writes no row')
  t.is(db.behind, null, 'not behind')
  const id = genId()
  await stamped(db, 3, 'add-messages', { id, text: 'at 3', attachment: b4a.from('x') })
  const row = (await db.get('messages', id)).data
  t.is(row.text, 'at 3', 'an op stamped past the start lands')
  t.is(row.attachment, null, 'at the start, which does not name the field')
})

test('version: genesis is written at the target, so the creator keeps fields and routes newer than the start', async (t) => {
  const s = dated(
    { version: 2, start: 1, target: 2 },
    {
      routes: { '@cero/set-device': 2 },
      types: { '@cero/member': { name: 2 }, '@cero/device': { name: 2 } }
    }
  )
  const { db, identity } = await bootstrapped(t, { spec: s })
  t.is(await versionRow(db), 2, 'genesis raised it to the target')
  t.is((await db.get('members', identity.id)).data?.name, 'first', 'the member row keeps it')
  const [device] = (await db.get('devices')).data
  t.is(device?.name, 'first', 'and the device row')
})

test('version: an op after a raise in the same apply runs at the raised version', async (t) => {
  const s = dated(
    { version: 2, start: 1, target: 1 },
    { types: { '@cero/messages': { attachment: 2 } } }
  )
  const { db } = await bootstrapped(t, { spec: s })
  t.is(await versionRow(db), null, 'at the start')
  const id = genId()
  await db.bee.append([
    wrap(2, spec.dispatch.encode('@cero/upgrade', { version: 2 })),
    wrap(
      2,
      spec.dispatch.encode('@cero/add-messages', { id, text: 'x', attachment: b4a.from('a') })
    )
  ])
  await db.bee.update()
  t.is(await versionRow(db), 2, 'raised')
  t.alike(
    (await db.get('messages', id)).data?.attachment,
    b4a.from('a'),
    'the op after it names the field'
  )
})

test('version: a device below a raise skips the ops after it in the same apply', async (t) => {
  const { db } = await bootstrapped(t)
  const id = genId()
  await db.bee.append([
    wrap(2, spec.dispatch.encode('@cero/upgrade', { version: 2 })),
    wrap(2, spec.dispatch.encode('@cero/add-messages', { id, text: 'after the raise' }))
  ])
  await db.bee.update()
  t.is(db.behind, 2, 'behind')
  t.absent((await db.get('messages', id)).data, 'the op after the raise is past this build')
  await waitFor(async () => (await marker(db, 'cero/skipped')) === 2)
  t.pass('and recorded')
})

test('version: a write on a route newer than the version is refused before it reaches the log', async (t) => {
  const s = dated({ version: 2, start: 1, target: 1 }, { routes: { '@cero/add-tasks': 2 } })
  const { db } = await bootstrapped(t, { spec: s })
  const length = db.bee.local.length
  const err = await db.put('tasks', { title: 'x' }).catch((e) => e)
  t.is(err?.code, 'UNSUPPORTED', 'refused')
  t.is(db.bee.local.length, length, 'nothing appended')
})

test('version: a store written under contracts 1 and 2, opened under 3, keeps every row', async (t) => {
  const { db, store, identity } = await bootstrapped(t)
  const { data: one } = await db.put('messages', { text: 'one', attachment: b4a.from('1') })
  await db.set('profile', { name: 'one', avatar: b4a.from('1') })
  const { key, keyPair, encryptionKey } = db
  await db.close()

  const open = async (meta) => {
    const again = new Database({
      store,
      identity,
      spec: rebuilt(meta),
      key,
      keyPair,
      encryptionKey
    })
    await again.ready()
    t.teardown(() => again.close().catch(() => {}), { order: 4 })
    return again
  }
  // each a build that kept no history: it starts at its own contract, and all it has is since 0
  const two = await open({ version: 2, start: 2, target: 2 })
  const { data: task } = await two.put('tasks', { title: 'two', done: true })
  await two.set('messages', { id: one.id, text: 'two' })
  await two.close()

  // newer rules apply the whole log again, every op stamped below this start
  const three = await open({ version: 3, start: 3, target: 3, rules: spec.meta.rules + 1 })
  const message = (await three.get('messages', one.id)).data
  t.is(message.text, 'two', 'a row both wrote')
  t.alike(message.attachment, b4a.from('1'), 'with the field the first wrote')
  const profile = (await three.get('profile')).data
  t.is(profile.name, 'one', 'a single')
  t.alike(profile.avatar, b4a.from('1'), 'whole')
  t.is((await three.get('tasks', task.id)).data?.done, true, 'a row the second wrote')
  t.is((await three.get('members', identity.id)).data?.role, 'owner', 'the owner')
  t.is(three.behind, null, 'not behind')
  const { data: row } = await three.put('messages', { text: 'three' })
  t.ok((await three.get('messages', row.id)).data, 'and it writes')
})

// what a database appends, each op with the stamp it carries
function appended(db) {
  const nodes = []
  const append = db.bee.append.bind(db.bee)
  db.bee.append = (value, opts) => {
    for (const node of [].concat(value)) nodes.push(unwrap(node))
    return append(value, opts)
  }
  return nodes
}

const fileId = () =>
  encodeId(
    Identity.randomBytes(32),
    { blockOffset: 0, blockLength: 1, byteOffset: 0, byteLength: 2 },
    'image/png'
  )

// a row as the build before reads it: the fields it has
const known = (row, older) => Object.fromEntries(Object.keys(older).map((k) => [k, row[k]]))

test('version: a device on the next build writes as the version, bytes the build before decodes exactly', async (t) => {
  const { db, identity } = await makeDb(t, { spec: next })
  const nodes = appended(db)
  await db.bootstrap({ name: 'first' })
  t.is(db.version, 2, 'a newer build')
  t.is(await versionRow(db), null, 'which holds its database at the start')

  const photo = fileId()
  const { data: row } = await db.put('messages', { text: 'hi', photo })
  await db.set('messages', { id: row.id, text: 'again' })
  await db.set('profile', { name: 'me', photo })
  await db.set('members', { id: identity.id, name: 'renamed' })
  await db.set('devices', { id: hid.encode(db.writerKey), name: 'phone' })
  await db.call('add-invite', { id: b4a.toHex(Identity.randomBytes(32)), role: 'member' })
  await db.del('messages', row.id)

  const names = []
  for (const { version, body } of nodes) {
    const { name, value } = spec.dispatch.decode(body)
    names.push(name)
    t.is(version, 1, `${name} is stamped with the version`)
    t.alike(spec.dispatch.encode(name, value), body, `${name} is what the build before writes`)
  }
  t.alike(
    names,
    [
      '@cero/upgrade',
      '@cero/add-writer',
      '@cero/add-member',
      '@cero/set-device',
      '@cero/add-messages',
      '@cero/add-messages',
      '@cero/set-profile',
      '@cero/set-member',
      '@cero/set-device',
      '@cero/add-invite',
      '@cero/del-messages'
    ],
    "a collection, a single, a builtin extended and Cero's own ops"
  )
})

test('version: a second device on the next build claims its seat as the version', async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })
  const b = await makePeer(t, testnet, {
    identity,
    topic,
    spec: next,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  const nodes = appended(b.db)
  await b.db.claim()
  t.ok(b.db.writable, 'seated')
  const [{ version, body }] = nodes
  t.is(spec.dispatch.decode(body).name, '@cero/add-writer', 'by its add-writer')
  t.is(version, 1, 'stamped with the version')
})

// a release whose Cero rules date the device's name past the version a room written before it holds
const named = () =>
  dated({ version: 2, start: 1, target: 2 }, { types: { '@cero/device': { name: 2 } } })

test("version: an owner's device recovering on a newer release raises the version before it writes its device row", async (t) => {
  const testnet = await makeTestnet(t)
  const identity = new Identity()
  await identity.ready()
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { identity, topic })
  await a.db.bootstrap({ name: 'a' })
  const b = await makePeer(t, testnet, {
    identity,
    topic,
    spec: named(),
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await b.db.bootstrap({ recovering: true, name: 'phone' })
  t.is(await versionRow(b.db), 2, 'raised to its target')
  const { data: device } = await b.db.get('devices', hid.encode(b.db.writerKey))
  t.is(device?.name, 'phone', 'and its row keeps the name')
})

test("version: a member's device linking on a newer release writes its device row without what the version does not have", async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const room = { topic, key: a.db.key, encryptionKey: a.db.encryptionKey }
  const b = await makePeer(t, testnet, room)
  await waitForConnection(a.network)
  await admit(a.db, b.db)
  const phone = await makePeer(t, testnet, { ...room, identity: b.identity, spec: named() })
  await phone.db.bootstrap({ recovering: true, name: 'phone' })
  t.ok(phone.db.writable, 'seated')
  const { data: device } = await phone.db.get('devices', hid.encode(phone.db.writerKey))
  t.ok(device, 'its row is written')
  t.is(device.name, null, 'without the name its version has no field for')
  t.is(await versionRow(phone.db), null, 'a member does not raise')
})

// a database the build before wrote, opened on a build that asks for the version adding a message's attachment
async function upgraded(t) {
  const { db, store, identity } = await bootstrapped(t)
  const { key, keyPair, encryptionKey } = db
  await db.close()
  const s = dated(
    { version: 2, start: 1, target: 2 },
    { types: { '@cero/messages': { attachment: 2 } } }
  )
  const again = new Database({ store, identity, spec: s, key, keyPair, encryptionKey })
  await again.ready()
  t.teardown(() => again.close().catch(() => {}), { order: 4 })
  return again
}

test("version: an owner's write on a newer build raises the version in its own batch, so it names what that version adds", async (t) => {
  const db = await upgraded(t)
  // the raise the open schedules held back: the write alone raises it
  db._raise = async () => {}
  const nodes = appended(db)
  const attachment = b4a.from('a')
  const { data: row } = await db.put('messages', { text: 'x', attachment })
  t.alike((await db.get('messages', row.id)).data.attachment, attachment, 'it keeps the field')
  t.is(await versionRow(db), 2, 'raised')
  t.alike(
    nodes.map(({ version, body }) => [spec.dispatch.decode(body).name, version]),
    [
      ['@cero/upgrade', 1],
      ['@cero/add-messages', 2]
    ],
    'the upgrade first, and the write at the version it raised'
  )
})

test("version: an owner's removal of what is already gone appends nothing on a newer build, and rotates no key", async (t) => {
  const db = await upgraded(t)
  db._raise = async () => {}
  const nodes = appended(db)
  const seq = db.keyring.seq
  await db.del('devices', genId())
  t.is(nodes.length, 0, 'no raise in front of it')
  t.is(db.keyring.seq, seq, 'and no rotation')
})

test("version: an owner's raise on its own is one upgrade", async (t) => {
  const db = await upgraded(t)
  const nodes = appended(db)
  await waitFor(async () => (await versionRow(db)) === 2)
  t.alike(
    nodes.map(({ body }) => spec.dispatch.decode(body).name),
    ['@cero/upgrade'],
    'it carries no second one'
  )
})

test('version: a write naming what the version does not have yet is refused with UNSUPPORTED, and nothing is appended', async (t) => {
  const { db, identity } = await bootstrapped(t, { spec: next })
  db.after('ping', () => {})
  const { data: row } = await db.put('messages', { text: 'kept', tag: null })
  const length = db.bee.local.length

  const refused = async (write, thing) => {
    const err = await write.catch((e) => e)
    t.is(err?.code, 'UNSUPPORTED', thing)
    t.ok(String(err?.message).includes(thing), 'named')
  }
  await refused(db.put('messages', { text: 'x', tag: 'held' }), "'tag' in 'messages'")
  await refused(db.put('messages', { text: 'x', cover: fileId() }), "'cover' in 'messages'")
  await refused(db.set('messages', { id: row.id, tag: 'held' }), "'tag' in 'messages'")
  await refused(db.set('profile', { bio: 'held' }), "'bio' in 'profile'")
  await refused(db.set('members', { id: identity.id, alias: 'held' }), "'alias' in 'members'")
  await refused(db.put('visits', { date: 'today' }), "'visits'")
  await refused(db.del('visits', 'v1'), "'visits'")
  await refused(db.set('prefs', { theme: 'dark' }), "'prefs'")
  await refused(db.call('ping', { x: 'now' }), "'ping'")
  const batch = db.tx(async (tx) => {
    await tx.put('messages', { text: 'beside it' })
    await tx.put('visits', { date: 'today' })
  })
  await refused(batch, "'visits'")
  t.is(db.bee.local.length, length, 'nothing appended')
  t.is((await db.get('messages')).data.length, 1, 'nor applied')
})

// where a field was never written a yes/no reads as no and a number as 0, so a row read back carries both
test('version: a row read and written back is not refused for the yes/no and the number its version has none of', async (t) => {
  const { db } = await bootstrapped(t, { spec: next })
  const { data: row } = await db.put('messages', { text: 'kept' })
  const read = (await db.get('messages', row.id)).data
  t.alike([read.seen, read.stars], [false, 0], 'as they read where nothing wrote them')

  await db.set('messages', { id: row.id, text: 'set' })
  t.is(
    (await db.get('messages', row.id)).data.text,
    'set',
    'a set merges the stored row, and goes in'
  )
  await db.put('messages', { ...read, text: 'put' })
  t.is(
    (await db.get('messages', row.id)).data.text,
    'put',
    'so does the row put back as it was read'
  )

  for (const [held, thing] of [
    [{ seen: true }, "'seen' in 'messages'"],
    [{ stars: 3 }, "'stars' in 'messages'"]
  ]) {
    const err = await db.set('messages', { id: row.id, ...held }).catch((e) => e)
    t.is(err?.code, 'UNSUPPORTED', `${thing}: a value it would lose is refused still`)
  }
})

test("version: after the owner's raise the same writes land with what they name", async (t) => {
  const { db, identity } = await bootstrapped(t, { spec: next })
  db.after('ping', (ctx) => ctx.put('messages', { text: ctx.row.x }))
  await raise(db, 2)
  t.is(db.behind, null, 'the build has the version')
  const nodes = appended(db)

  const cover = fileId()
  const { data: row } = await db.put('messages', { text: 'x', tag: 'now', cover })
  await db.set('profile', { bio: 'now' })
  await db.set('members', { id: identity.id, alias: 'now' })
  const { data: visit } = await db.put('visits', { date: 'today' })
  await db.set('prefs', { theme: 'dark' })
  await db.call('ping', { x: 'pinged' })

  const message = (await db.get('messages', row.id)).data
  t.alike(
    [message.tag, message.cover],
    ['now', cover],
    'a field of a collection, a file among them'
  )
  t.is((await db.get('profile')).data.bio, 'now', 'of a single')
  t.is((await db.get('members', identity.id)).data.alias, 'now', 'of a builtin')
  t.ok((await db.get('visits', visit.id)).data, 'a collection')
  t.is((await db.get('prefs')).data.theme, 'dark', 'a single')
  const texts = (await db.get('messages')).data.map((m) => m.text)
  t.ok(texts.includes('pinged'), 'an action')
  t.ok(
    nodes.every((n) => n.version === 2),
    'each stamped with the version'
  )
})

test('version: what a hook writes is cut to the stamp of the op it runs in', async (t) => {
  const { db } = await bootstrapped(t, { spec: next })
  db.after('put', async (ctx) => {
    if (ctx.name !== 'messages') return
    await ctx.set('profile', { name: ctx.row.text, bio: `bio of ${ctx.row.text}` })
  })
  await db.put('messages', { text: 'one' })
  let profile = (await db.get('profile')).data
  t.is(profile.name, 'one', 'the hook wrote')
  t.is(profile.bio, null, 'without what the version does not have')

  await raise(db, 2)
  await db.put('messages', { text: 'two' })
  profile = (await db.get('profile')).data
  t.is(profile.bio, 'bio of two', 'once raised, with it')

  // an op written before the raise syncs late: its hook writes as of its stamp, not the version
  await stamped(db, 1, 'add-messages', { id: genId(), text: 'late' })
  profile = (await db.get('profile')).data
  t.is(profile.name, 'late', 'the late op wrote')
  t.is(profile.bio, 'bio of two', 'and left what its stamp has no field for as stored')
})

test('version: a hook naming a route the version does not have refuses its op, in the dry run and at apply', async (t) => {
  const errors = []
  const { db } = await bootstrapped(t, { spec: next, onerror: (err) => errors.push(err) })
  db.after('put', (ctx) => ctx.name === 'records' && ctx.put('visits', { date: 'today' }))
  const length = db.bee.local.length
  const err = await db.put('records', { text: 'x' }).catch((e) => e)
  t.is(err?.code, 'REFUSED', 'refused before the log')
  t.is(db.bee.local.length, length, 'nothing appended')

  const id = genId()
  await stamped(db, 1, 'add-records', { id, text: 'appended anyway' })
  t.absent((await db.get('records', id)).data, 'and refused at apply')
  t.ok(
    errors.some((e) => e.code === 'REFUSED'),
    'as a refusal'
  )
})

test('version: devices on two builds read the same rows before and after the raise', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })
  const room = { topic, key: a.db.key, encryptionKey: a.db.encryptionKey }
  // b on the release that turns on what the next one held back, c on the next one
  const b = await makePeer(t, testnet, {
    ...room,
    spec: { ...next, meta: { ...next.meta, target: 2 } }
  })
  const c = await makePeer(t, testnet, { ...room, spec: next })
  await waitForConnection(a.network)
  await admit(a.db, b.db)
  await admit(a.db, c.db)
  await waitFor(() => b.db.writable && c.db.writable)

  const { data: row } = await b.db.put('messages', { text: 'from b' })
  await c.db.set('profile', { name: 'from c' })
  const everywhere = async (fn) => {
    for (const peer of [a, b, c]) await waitFor(() => fn(peer.db))
  }
  await everywhere(async (db) => (await db.get('messages', row.id)).data)
  await everywhere(async (db) => (await db.get('profile')).data)
  const before = (await a.db.get('messages', row.id)).data
  for (const peer of [b, c]) {
    const on = (await peer.db.get('messages', row.id)).data
    t.alike(known(on, before), before, 'the same row on the build before and the next')
    t.is(on.tag, null, 'with nothing the version does not have')
    t.alike(
      known((await peer.db.get('profile')).data, (await a.db.get('profile')).data),
      (await a.db.get('profile')).data,
      'the same single'
    )
  }
  t.is(await versionRow(a.db), null, 'nobody raised it')

  await a.db.set('members', { id: b.identity.id, role: 'owner' })
  await everywhere(async (db) => (await versionRow(db)) === 2)
  t.pass("the new owner's device raised it")
  await waitFor(() => a.db.behind === 2)
  t.is(c.db.behind, null, 'the next build has it')

  await b.db.set('messages', { id: row.id, tag: 'from b' })
  await waitFor(async () => (await c.db.get('messages', row.id)).data?.tag === 'from b')
  await c.db.set('profile', { bio: 'from c' })
  await waitFor(async () => (await b.db.get('profile')).data?.bio === 'from c')
  t.alike(
    (await b.db.get('messages', row.id)).data,
    (await c.db.get('messages', row.id)).data,
    'the two builds read the same row after the raise'
  )
  t.alike((await b.db.get('profile')).data, (await c.db.get('profile')).data, 'and single')
  t.alike((await a.db.get('messages', row.id)).data, before, 'the build before keeps what it read')
})

// ─── diff watchers: Database.changes ──────────────────────────────────────

test('changes: initial batch is the current rows as inserts with reset', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { text: 'a' })
  await db.put('messages', { text: 'b' })

  const stream = db.changes('messages')
  t.teardown(() => stream.destroy())
  const [first] = await collect(stream, 1)

  t.is(first.reset, true, 'initial batch resets')
  t.is(first.changes.length, 2, 'both rows arrive')
  t.ok(
    first.changes.every((c) => c.prev === null && c.next),
    'all inserts'
  )
})

test('changes: empty collection → empty initial batch, then deltas', async (t) => {
  const { db } = await bootstrapped(t)
  const stream = db.changes('messages')
  t.teardown(() => stream.destroy())
  const batches = []
  stream.on('data', (b) => batches.push(b))

  await waitFor(async () => batches.length >= 1 || null)
  t.is(batches[0].reset, true)
  t.is(batches[0].changes.length, 0, 'empty initial')

  const { data: row } = await db.put('messages', { text: 'new' })
  await waitFor(async () => batches.length >= 2 || null)
  const second = batches[1]
  t.is(second.reset, false)
  t.is(second.changes.length, 1)
  t.is(second.changes[0].prev, null, 'insert has no prev')
  t.is(second.changes[0].next.id, row.id)

  await db.set('messages', { id: row.id, text: 'edited' })
  await waitFor(async () => batches.length >= 3 || null)
  t.is(batches[2].changes[0].prev.text, 'new', 'update carries prev')
  t.is(batches[2].changes[0].next.text, 'edited', 'and next')

  await db.del('messages', row.id)
  await waitFor(async () => batches.length >= 4 || null)
  t.is(batches[3].changes[0].prev.text, 'edited', 'delete carries prev')
  t.is(batches[3].changes[0].next, null, 'and no next')
})

test('since: the rows that changed since the last settle, after a restart too', async (t) => {
  const { db, store, identity } = await bootstrapped(t)
  const pairs = ({ changes }) =>
    changes.map(({ prev, next }) => [prev?.text ?? null, next?.text ?? null]).sort()

  const first = await db.since('messages', 'index')
  t.is(first.reset, true, 'nothing settled yet')
  t.alike(first.changes, [], 'and no row yet')
  await first.settle()

  await db.put('messages', { text: 'a' })
  const second = await db.since('messages', 'index')
  t.is(second.reset, false)
  t.alike(pairs(second), [[null, 'a']])
  await second.settle()
  t.alike(pairs(await db.since('messages', 'index')), [], 'settled: nothing since')

  const [a] = (await db.get('messages')).data
  await db.set('messages', { id: a.id, text: 'edited' })
  const { data: b } = await db.put('messages', { text: 'b' })
  await db.del('messages', b.id)
  const { key, encryptionKey, keyPair } = db
  await db.close()

  const again = new Database({ store, identity, spec, key, encryptionKey, keyPair })
  await again.ready()
  t.teardown(() => again.close().catch(() => {}), { order: 5 })
  const third = await again.since('messages', 'index')
  t.is(third.reset, false, 'the point outlives a restart')
  t.alike(pairs(third), [['a', 'edited']], 'a row written and deleted in between is no change')
  t.is((await again.since('messages', 'other')).reset, true, 'another mark has its own point')
})

test('since: changes taken and not settled start over, with every row', async (t) => {
  const { db } = await bootstrapped(t)
  const texts = ({ changes }) => changes.map(({ next }) => next.text).sort()
  await db.put('messages', { text: 'a' })
  await (await db.since('messages', 'index')).settle()
  await db.put('messages', { text: 'b' })
  t.alike(texts(await db.since('messages', 'index')), ['b'], 'taken')
  const next = await db.since('messages', 'index')
  t.is(next.reset, true, 'what its caller wrote may be ahead of the point')
  t.alike(texts(next), ['a', 'b'])
  await next.settle()
  const none = await db.since('messages', 'index')
  t.alike([none.reset, none.changes], [false, []], 'no change taken: the point stands')
  t.is((await db.since('messages', 'index')).reset, false)
})

test('since: a view applied again loses no change, and a call made meanwhile waits for it', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { text: 'a' })
  await (await db.since('messages', 'index')).settle()
  await db.put('messages', { text: 'b' })
  // a view another build applied, as one a fast-forward lands on: the log is applied again
  db.version += 1
  db._replica._onmove()
  const { changes } = await db.since('messages', 'index')
  t.ok(
    changes.some(({ next }) => next?.text === 'b'),
    'the row written since is told'
  )
  t.is((await db.get('messages')).data.length, 2, 'read once the view was whole again')
})

test('since: asked as a view starts being applied again, or while it is, it never tells a row gone', async (t) => {
  const { db } = await bootstrapped(t)
  for (const text of ['a', 'b', 'c']) await db.put('messages', { text })
  await (await db.since('messages', 'index')).settle()
  const gone = ({ changes }) => changes.some(({ next }) => !next)
  // under way before the view moves: it reads the view it started on
  const early = db.since('messages', 'index')
  db.version += 1
  db._replica._onmove()
  let rebuilt = false
  db._replica.rebuilding.then(() => (rebuilt = true))
  t.absent(gone(await early), 'one already under way')
  let missed = false
  while (!rebuilt) {
    if (gone(await db.since('messages', 'index'))) missed = true
    await new Promise((resolve) => setImmediate(resolve))
  }
  t.absent(missed, 'every call in between waited for the view')
})

test('since: a point of another view, one that does not read, or one whose blocks do not come, starts over', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { text: 'a' })
  const head = db.view.engine.head()
  const kept = (key, length) => b4a.concat([key, c.encode(c.uint, length)])
  const mark = (value) => db.bee.local.setUserData('cero/since/index', value)
  const all = async () => {
    const { reset, changes } = await db.since('messages', 'index')
    return [reset, changes.map(({ next }) => next.text)]
  }
  // the bound's timer holds nothing open: the test does, as an app's connections would
  const busy = setInterval(() => {}, 1000)
  t.teardown(() => clearInterval(busy))
  await mark(kept(Identity.randomBytes(32), 1))
  t.alike(await all(), [true, ['a']], 'another view, which nobody holds')
  await mark(b4a.from('not a point'))
  t.alike(await all(), [true, ['a']], 'one that does not read')

  // a point in a view whose older blocks this device never fetched: its read never ends
  await mark(kept(head.key, head.length))
  let stuck = null
  const snapshot = db.view.snapshot.bind(db.view)
  db.view.snapshot = () => {
    const snap = snapshot()
    const diff = snap.diff.bind(snap)
    snap.diff = (col, query) => {
      if (!query.from) return diff(col, query)
      // cut short, its read fails, as one whose blocks were asked of a peer does
      stuck = {
        destroyed: false,
        [Symbol.asyncIterator]: () => ({
          next: () => new Promise((resolve, reject) => (stuck.cut = reject))
        }),
        destroy() {
          stuck.destroyed = true
          stuck.cut(new Error('cut'))
        }
      }
      return stuck
    }
    return snap
  }
  t.alike(await all(), [true, ['a']], 'one whose blocks do not come')
  t.ok(stuck.destroyed, 'and its read is let go')
  db.view.snapshot = snapshot
})

test('since: a point settled after the view moved to another core is dropped, not an error', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('messages', { text: 'a' })
  const { settle } = await db.since('messages', 'index')
  db.version += 1
  db._replica._onmove()
  await db._replica.rebuilding
  await t.execution(settle(), 'nothing to keep')
  t.is((await db.since('messages', 'index')).reset, true, 'the next call starts over')
})

test('changes: bursts fold losslessly — replay always equals get', async (t) => {
  const { db } = await bootstrapped(t)
  const stream = db.changes('messages')
  t.teardown(() => stream.destroy())
  const batches = []
  stream.on('data', (b) => batches.push(b))

  const rows = []
  for (let i = 0; i < 12; i++) {
    const { data } = await db.put('messages', { text: `m${i}` })
    rows.push(data)
  }
  await db.set('messages', { id: rows[0].id, text: 'm0-edited' })
  await db.del('messages', rows[1].id)

  await waitFor(async () => {
    const map = replay(batches)
    return map.size === 11 && map.get(rows[0].id)?.text === 'm0-edited' && !map.has(rows[1].id)
  })
  const { data: truth } = await db.get('messages')
  const map = replay(batches)
  t.is(map.size, truth.length, 'replayed size matches get')
  t.ok(
    truth.every((r) => map.get(r.id)?.text === r.text),
    'replayed rows match get exactly'
  )
})

test('changes: query filters scope the deltas', async (t) => {
  const { db } = await bootstrapped(t)
  const stream = db.changes('messages', { search: 'keep' })
  t.teardown(() => stream.destroy())
  const batches = []
  stream.on('data', (b) => batches.push(b))

  const { data: kept } = await db.put('messages', { text: 'keep me' })
  await db.put('messages', { text: 'drop me' })
  await waitFor(async () => replay(batches).size === 1 || null)
  t.is(replay(batches).get(kept.id)?.text, 'keep me', 'only matching rows surface')

  await db.set('messages', { id: kept.id, text: 'now dropped' })
  await waitFor(async () => replay(batches).size === 0 || null)
  const last = batches[batches.length - 1]
  t.is(last.changes[0].next, null, 'a row leaving the filter arrives as prev-only')
})

test('changes: writes to another collection do not wake the stream', async (t) => {
  const { db } = await bootstrapped(t)
  const stream = db.changes('messages')
  t.teardown(() => stream.destroy())
  const batches = []
  stream.on('data', (b) => batches.push(b))
  await collect(stream, 1)

  await db.set('profile', { name: 'other' })
  await new Promise((r) => setTimeout(r, 300))
  t.is(batches.length, 1, 'no batch for unrelated collections')
})

test('changes: replicated writes surface on the peer', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'a' })

  const b = await makePeer(t, testnet, {
    identity: new Identity(),
    topic,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey
  })
  await waitForConnection(a.network)
  await waitForConnection(b.network)

  const stream = b.db.changes('messages')
  t.teardown(() => stream.destroy())
  const batches = []
  stream.on('data', (x) => batches.push(x))

  const { data: row } = await a.db.put('messages', { text: 'over the wire' })
  await waitFor(async () => replay(batches).has(row.id) || null)
  t.is(replay(batches).get(row.id).text, 'over the wire')
})

test('changes: singles emit prev/next of the one row', async (t) => {
  const { db } = await bootstrapped(t)
  const stream = db.changes('profile')
  t.teardown(() => stream.destroy())
  const batches = []
  stream.on('data', (b) => batches.push(b))
  await waitFor(async () => batches.length >= 1 || null)

  await db.set('profile', { name: 'first' })
  await waitFor(async () => batches.length >= 2 || null)
  t.is(batches[1].changes[0].prev, null)
  t.is(batches[1].changes[0].next.name, 'first')

  await db.set('profile', { name: 'second' })
  await waitFor(async () => batches.length >= 3 || null)
  t.is(batches[2].changes[0].prev.name, 'first')
  t.is(batches[2].changes[0].next.name, 'second')
})

test('changes: an upgrade rebuild mid-stream re-emits a reset batch', async (t) => {
  const { db, store, identity } = await bootstrapped(t)

  const { data: kept } = await db.put('messages', { text: 'kept' })
  const futureId = genId()
  const future = db.version + 1
  await raise(db, future)
  await stamped(db, future, 'add-messages', { id: futureId, text: 'future' })
  const { key, keyPair, encryptionKey } = db
  await db.close()

  const upgraded = rebuilt({ version: future })
  const again = new Database({ store, identity, spec: upgraded, key, keyPair, encryptionKey })
  await again.ready()
  t.teardown(() => again.close().catch(() => {}), { order: 4 })

  const stream = again.changes('messages')
  t.teardown(() => stream.destroy())
  const batches = []
  stream.on('data', (b) => batches.push(b))
  await waitFor(async () => batches.length >= 1 || null)

  const map = replay(batches)
  t.is(batches[0].reset, true)
  t.ok(map.has(kept.id), 'pre-upgrade row present')
  t.ok(map.has(futureId), 'once-skipped op included after rebuild')
})

test('write: sets racing close reject cleanly instead of crashing', async (t) => {
  const { db } = await bootstrapped(t)
  const races = []
  for (let i = 0; i < 25; i++) races.push(db.set('messages', { id: `m${i}`, text: 'racer' }))
  const closed = db.close()
  const errors = await Promise.all(
    races.map((p) =>
      p.then(
        () => null,
        (err) => err
      )
    )
  )
  await closed
  for (const err of errors) {
    if (err && !(err.code === 'CLOSED' || err.code === 'NOT_WRITABLE')) {
      t.fail(`write leaked a raw error: ${err.name}: ${err.message}`)
      return
    }
  }
  t.pass('every racing write settled with a clean cero error or success')
})

test('write: one stamped as the database closes rejects CLOSED', async (t) => {
  const { db } = await bootstrapped(t)
  const stamp = db._stamp.bind(db)
  // the close lands between an op's stamp and its seed
  db._stamp = async (view) => {
    const at = await stamp(view)
    await db.close()
    return at
  }
  await t.exception(db.set('messages', { id: 'late', text: 'late' }), /CLOSED/)
})

// a device behind merges a set from a view that lacks the newer writes and appends the whole row:
// every device would then take its stale copy. So a device behind reads, syncs and leaves, but
// does not write
test('gate: a device behind the version reads but does not write', async (t) => {
  const { db } = await bootstrapped(t)
  const { data: row } = await db.put('messages', { text: 'mine' })
  await raise(db, db.version + 1)
  t.is(db.behind, db.version + 1, 'behind')

  const writes = {
    put: () => db.put('messages', { text: 'x' }),
    set: () => db.set('messages', { id: row.id, text: 'stale' }),
    del: () => db.del('messages', row.id)
  }
  for (const [name, write] of Object.entries(writes)) {
    const err = await write().catch((e) => e)
    t.is(err?.code, 'BEHIND', `${name} throws BEHIND`)
  }
  t.is((await db.get('messages', row.id)).data?.text, 'mine', 'reads go on')
})

test('gate: a stale set from a device behind never lands on the newer row', async (t) => {
  const { a, b } = await members(t)
  const { data: row } = await a.db.put('messages', { text: 'first' })
  await waitFor(async () => (await b.db.get('messages', row.id)).data)

  // the owner updates its app, and its device moves the database to it
  a.db.version = spec.meta.version + 1
  await raise(a.db, a.db.version)
  await waitFor(() => b.db.behind === a.db.version)
  await a.db.set('messages', { id: row.id, text: 'newer' })

  const err = await b.db.set('messages', { id: row.id, text: 'stale' }).catch((e) => e)
  t.is(err?.code, 'BEHIND', 'the stale write is refused')
  await a.db.bee.update()
  t.is((await a.db.get('messages', row.id)).data?.text, 'newer', 'the newer row stands')
})

test('gate: behind, a batch, an invite and a rotation wait too, and nothing reaches the log', async (t) => {
  const { db } = await bootstrapped(t)
  const { data: row } = await db.put('messages', { text: 'mine' })
  await raise(db, db.version + 1)
  const length = db.bee.local.length

  const attempts = {
    batch: () =>
      db.tx(async (tx) => {
        await tx.put('messages', { text: 'a' })
        await tx.set('messages', { id: row.id, text: 'b' })
      }),
    invite: () => db.call('add-invite', { id: 'x', role: 'member', createdAt: Date.now() }),
    rotation: () => db.rotate()
  }
  for (const [name, attempt] of Object.entries(attempts)) {
    const err = await attempt().catch((e) => e)
    t.is(err?.code, 'BEHIND', `${name} throws BEHIND`)
  }
  t.is(db.bee.local.length, length, 'nothing reached the log')
  t.is((await db.get('messages', row.id)).data?.text, 'mine', 'the row is as it was')
})

test('gate: a member behind can still leave, and the others apply it', async (t) => {
  const { a, b } = await members(t)
  await raise(a.db, a.db.version + 1)
  await waitFor(() => b.db.behind !== null && a.db.behind !== null)

  await b.db.del('members', b.identity.id)
  await waitFor(async () => !(await a.db.get('members', b.identity.id)).data)
  t.pass('the owner, behind as well, applied the leave')
})

test('gate: a removal applied while behind starts no rotation on this device, nor an error', async (t) => {
  const { a, b } = await members(t)
  let audits = 0
  let release = null
  const behind = new Promise((resolve) => (release = resolve))
  const audit = a.db.rotation._audit.bind(a.db.rotation)
  a.db.rotation._audit = () => behind.then(audit).finally(() => audits++)
  // her own leave: a removal this device makes carries its rotation before it is behind
  await b.db.del('members', b.identity.id)
  await waitFor(async () => !(await a.db.get('members', b.identity.id)).data)
  await raise(a.db, a.db.version + 1)
  t.is(a.db.behind, a.db.version + 1, 'behind before the audit ran')
  release()

  await waitFor(() => audits >= 1)
  t.absent(
    a.errors.find((e) => e.code === 'BEHIND'),
    'the audit did not try to write'
  )
  t.is((await a.db.view.find(`@${a.db.ns}/epochs`, {}).toArray()).length, 0, 'no rotation')
})

test('gate: a device behind before the key its removal carries reports nothing, and rotates nothing', async (t) => {
  const { a, b } = await members(t)
  const rotate = a.db.rotation._rotate.bind(a.db.rotation)
  a.db.rotation._rotate = async (...args) => {
    // past the write queue, which waits for the removal and its key
    await stamped(a.db, a.db.version, 'upgrade', { version: a.db.version + 1 })
    return rotate(...args)
  }

  await a.db.del('members', b.identity.id)
  t.is(a.db.behind, a.db.version + 1, 'behind before its rotation')
  t.absent((await a.db.get('members', b.identity.id)).data, 'the removal landed')
  t.alike(a.errors, [], 'nothing is reported')
  t.is((await a.db.view.find(`@${a.db.ns}/epochs`, {}).toArray()).length, 0, 'no rotation')
})

// anyone holding the database key appends an optimistic node: whatever its stamp, it is refused
// for want of a member and moves nothing
test('gate: a node from a core no member owns raises nothing', async (t) => {
  const errors = []
  const { db, store } = await bootstrapped(t, { onerror: (err) => errors.push(err) })
  const kp = Identity.randomKeyPair()
  const core = store.get({
    keyPair: kp,
    manifest: { version: store.manifestVersion, signers: [{ publicKey: kp.publicKey }] }
  })
  await core.ready()
  t.teardown(() => core.close(), { order: 4 })
  const plain = { optimistic: true, encrypted: true, links: [] }
  const future = spec.dispatch.encode('@cero/add-messages', { id: genId(), text: 'future' })
  await core.append(Autobee.encodeValue(wrap(db.version + 1, future), plain))
  // a node after it, refused for want of a member, says the stranger's core was applied
  const present = spec.dispatch.encode('@cero/add-messages', { id: genId(), text: 'present' })
  await core.append(Autobee.encodeValue(wrap(db.version, present), plain))
  await db.bee.wakeup({ key: core.key, length: core.length })
  await waitFor(() => errors.some((e) => e.code === 'REFUSED'))

  t.is(db.behind, null, 'not behind')
  const put = await db.put('messages', { text: 'after' }).catch((e) => e)
  t.ok(put.data, 'the owner writes')
})

test("gate: a reader's far-future node raises nothing", async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'owner' })
  const b = await makePeer(t, testnet, { topic, key: a.db.key, encryptionKey: a.db.encryptionKey })
  await waitForConnection(a.network)
  await waitForConnection(b.network)
  await admit(a.db, b.db, 'reader')
  t.absent(b.db.writable, 'a reader has no writer seat')

  const future = spec.dispatch.encode('@cero/add-messages', { id: genId(), text: 'future' })
  await b.db.bee.append(wrap(2 ** 40, future), { optimistic: true })
  const present = spec.dispatch.encode('@cero/add-messages', { id: genId(), text: 'present' })
  await b.db.bee.append(wrap(b.db.version, present), { optimistic: true })
  await waitFor(() => a.errors.some((e) => e.code === 'REFUSED'))

  t.is(a.db.behind, null, 'the owner is not behind')
  t.is(b.db.behind, null, 'nor is the reader')
  const put = await a.db.put('messages', { text: 'owner write' }).catch((e) => e)
  t.ok(put.data, 'the owner writes')
})

// a join stamped past this build, where the version already is, waits for the update
test('gate: a join from a newer release, skipped as too new, applies once this device catches up', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const a = await makePeer(t, testnet, { topic })
  await a.db.bootstrap({ name: 'owner' })
  const b = await makePeer(t, testnet, { topic, key: a.db.key, encryptionKey: a.db.encryptionKey })
  await waitForConnection(a.network)
  await waitForConnection(b.network)

  const { Invite } = await import('../../src/pairing/invite.js')
  const { sealJoin } = await import('../../src/pairing/index.js')
  const invite = Invite.create({ key: a.db.key, address: a.db.address })
  const id = b4a.toHex(invite.id)
  await a.db.call('add-invite', { id, role: 'member', createdAt: Date.now() })
  await waitFor(async () => (await b.db.get('invites', id)).data)
  const future = a.db.version + 1
  await raise(a.db, future)

  const join = sealJoin(invite, b.identity, b.db.writerKey, Identity.randomBytes(32))
  const op = spec.dispatch.encode('@cero/join', join)
  await b.db.bee.append(wrap(future, op), { optimistic: true })
  const present = spec.dispatch.encode('@cero/add-messages', { id: genId(), text: 'present' })
  // a far-future node from a stranger's core, as anyone holding the key could send, must not hide the nearer one
  const kp = Identity.randomKeyPair()
  const core = a.store.get({
    keyPair: kp,
    manifest: { version: a.store.manifestVersion, signers: [{ publicKey: kp.publicKey }] }
  })
  await core.ready()
  t.teardown(() => core.close(), { order: 4 })
  const plain = { optimistic: true, encrypted: true, links: [] }
  await core.append(Autobee.encodeValue(wrap(2 ** 40, present), plain))
  await a.db.bee.wakeup({ key: core.key, length: core.length })
  // a node after the join, refused for want of a member, says the joiner's core was applied
  await b.db.bee.append(wrap(a.db.version, present), { optimistic: true })
  await waitFor(() => a.errors.some((e) => e.code === 'REFUSED'))
  t.absent((await a.db.get('members', b.identity.id)).data, 'not let in before the update')

  const { key, keyPair, encryptionKey } = a.db
  await a.db.close()
  const again = new Database({
    store: a.store,
    identity: a.identity,
    network: a.network,
    spec: rebuilt({ version: future }),
    key,
    keyPair,
    encryptionKey
  })
  await again.ready()
  t.teardown(() => again.close().catch(() => {}), { order: 4 })
  // the rebuilt view takes the joiner's core in again once it is announced, as a waiting join keeps doing
  await b.db.bee.append(wrap(a.db.version, present), { optimistic: true })
  await waitFor(async () => (await again.get('members', b.identity.id)).data)
  t.pass('the skipped join applied')
  t.is(again.behind, null, 'and nothing freezes')
})

test('gate: a database whose parent is behind is behind too: it does not write nor raise', async (t) => {
  const { db: root } = await bootstrapped(t)
  const { db } = await bootstrapped(t, { parent: root })
  const behind = root.version + 1
  await raise(root, behind)
  t.is(db.behind, behind, 'behind as its parent is')
  const err = await db.put('messages', { text: 'stale' }).catch((e) => e)
  t.is(err?.code, 'BEHIND', 'it does not write')

  // its own build asks for a version it has not reached
  const row = await versionRow(db)
  db.version += 1
  db.target = db.version
  await db._raise()
  t.is(await versionRow(db), row, 'and raises nothing')
})

test('gate: a raise applied during a write stops it', async (t) => {
  const { a, b } = await members(t)
  const { data: row } = await a.db.put('messages', { text: 'first' })
  await waitFor(async () => (await b.db.get('messages', row.id)).data)

  // b's set is past the entry check when the owner's raise lands in the drain it awaits
  const updated = b.db.bee.updated.bind(b.db.bee)
  let first = true
  b.db.bee.updated = async () => {
    if (first) {
      first = false
      t.is(b.db.behind, null, 'not behind when the set starts')
      await raise(a.db, a.db.version + 1)
      await waitFor(() => b.db.behind === a.db.version + 1)
    }
    return updated()
  }

  const length = b.db.bee.local.length
  const err = await b.db.set('messages', { id: row.id, text: 'stale' }).catch((e) => e)
  t.is(err?.code, 'BEHIND', 'the write is refused once behind')
  t.is(b.db.bee.local.length, length, 'nothing reached the log')
  t.is((await a.db.get('messages', row.id)).data?.text, 'first', 'the row stands')
})

// a joiner writes its join before it holds the key, and nothing else: a seat is no key
test('apply: a block written without the room key lands a join and nothing else', async (t) => {
  const errors = []
  const { db, store } = await bootstrapped(t, { onerror: (err) => errors.push(err) })
  const { wrap } = await import('../../src/database/envelope.js')
  const { Invite } = await import('../../src/pairing/invite.js')
  const { sealJoin } = await import('../../src/pairing/index.js')
  const invite = Invite.create({ key: db.key, address: db.address })
  await db.call('add-invite', { id: b4a.toHex(invite.id), role: 'member', createdAt: 1 })

  const identity = new Identity()
  await identity.ready()
  const kp = Identity.randomKeyPair()
  const core = store.get({
    keyPair: kp,
    manifest: { version: store.manifestVersion, signers: [{ publicKey: kp.publicKey }] }
  })
  await core.ready()
  t.teardown(() => core.close(), { order: 4 })
  const op = (verb, value) => wrap(db.version, spec.dispatch.encode(`@cero/${verb}`, value))
  const join = op('join', sealJoin(invite, identity, core.key, Identity.randomBytes(32)))
  await core.append(Autobee.encodeValue(join, { optimistic: true, encrypted: true, links: [] }))
  await db.bee.wakeup({ key: core.key, length: core.length })
  await waitFor(async () => (await db.get('members', identity.id)).data)
  t.pass('the join lands')

  const add = op('add-messages', { id: 'plain', text: 'no key', createdAt: 1, updatedAt: 1 })
  await core.append(b4a.concat([b4a.alloc(8), Autobee.encodeValue(add, {})]))
  await db.bee.wakeup({ key: core.key, length: core.length })
  await waitFor(async () => errors.length > 0 || (await db.get('messages', 'plain')).data)
  t.absent((await db.get('messages', 'plain')).data, 'a write from the seat it took does not')
})

test('apply: a join written without the room key at a newer version freezes nobody', async (t) => {
  const { db, store } = await bootstrapped(t, { onerror: () => {} })
  const { wrap } = await import('../../src/database/envelope.js')
  const { Invite } = await import('../../src/pairing/invite.js')
  const { sealJoin } = await import('../../src/pairing/index.js')
  const invite = Invite.create({ key: db.key, address: db.address })
  await db.call('add-invite', {
    id: b4a.toHex(invite.id),
    role: 'member',
    createdAt: 1,
    reuse: true
  })

  const identity = new Identity()
  await identity.ready()
  const kp = Identity.randomKeyPair()
  const core = store.get({
    keyPair: kp,
    manifest: { version: store.manifestVersion, signers: [{ publicKey: kp.publicKey }] }
  })
  await core.ready()
  t.teardown(() => core.close(), { order: 4 })
  const join = (version) =>
    wrap(
      version,
      spec.dispatch.encode(
        '@cero/join',
        sealJoin(invite, identity, core.key, Identity.randomBytes(32))
      )
    )
  await core.append(
    Autobee.encodeValue(join(db.version), { optimistic: true, encrypted: true, links: [] })
  )
  await db.bee.wakeup({ key: core.key, length: core.length })
  await waitFor(async () => (await db.get('members', identity.id)).data)

  // the seat it took holds WRITE, but not the key
  await core.append(b4a.concat([b4a.alloc(8), Autobee.encodeValue(join(db.version + 1), {})]))
  await db.bee.wakeup({ key: core.key, length: core.length })
  const { plainId } = await import('../../src/database/encryption.js')
  await waitFor(() => db.bee.plain.has(plainId(core.key, 1)))
  await db.bee.update()
  t.is(db.behind, null, 'nobody is held behind')
  const err = await db.put('messages', { id: 'mine', text: 'mine' }).then(
    () => null,
    (e) => e
  )
  t.is(err?.code, undefined, 'the owner still writes')
})

test('claim: a spent invite does not undo a writer admitted through the same membership', async (t) => {
  const { first, other, join } = await promised(t, 'member')
  await first.db.claim()
  const { db } = other
  const id = hid.encode(db.writerKey)
  await waitFor(async () => (await db.get('members', other.identity.id)).data)

  // Apply the second join after the first device spends the invite, before the second claim.
  const append = db.bee.append.bind(db.bee)
  db.bee.append = async (...args) => {
    db.bee.append = append
    await join(other)
    const refusal = await waitFor(() => db._vget('refusals', id))
    t.is(refusal.reason, 'spent')
    await t.exception(db._refused(), /DENIED/)
    return append(...args)
  }
  await db.claim()
  t.is((await db.get('devices', id)).data.memberId, other.identity.id)
  t.ok(db.writable, 'the admitted writer keeps its seat')
})
