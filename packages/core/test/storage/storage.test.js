import test from 'brittle'
import process from 'process'
import fs from 'fs'
import path from 'path'
import b4a from 'b4a'
import { Readable } from 'streamx'
import Corestore from 'corestore'
import HypercoreStorage from 'hypercore-storage'

import { Storage } from '../../src/storage/index.js'
import { WRITE_BUFFER } from '../../src/lib/constants.js'
import { readList, windowed } from '../../src/lib/query.js'
import { observe, waitFor, lifecycle } from '../helpers/index.js'
import database from '../fixtures/spec/local/db/index.js'

const spec = {
  database,
  meta: {
    ns: 'cero',
    refs: {
      master: { kind: 'single' },
      keypair: { kind: 'single' },
      settings: { kind: 'single' },
      drafts: { kind: 'collection', fields: ['text'] },
      tasks: { kind: 'collection', fields: ['title'], required: { title: 'string' } },
      'handle-keypairs': { kind: 'collection' }
    }
  }
}

const backends = ['rocks', 'bee']

async function make(t, backend) {
  const dir = await t.tmp()
  const storage = new Storage({ dir, spec, backend })
  await storage.ready()
  t.teardown(() => storage.close())
  return { storage, dir }
}

// ─── construction ────────────────────────────────────────────────────────────

test('a failed commit cannot delete a row on the next write or reopen', async (t) => {
  for (const backend of backends) {
    const { storage, dir } = await make(t, backend)
    await storage.put('drafts', { id: 'old', text: 'kept' })
    const { engine } = storage.db
    const commit = engine.commit
    engine.commit = async () => {
      engine.commit = commit
      throw new Error('commit failed')
    }
    await t.exception(storage.del('drafts', 'old'), /commit failed/)
    t.is((await storage.get('drafts', 'old')).data?.text, 'kept')
    await storage.put('drafts', { id: 'new', text: 'new' })
    await storage.close()
    const reopened = new Storage({ dir, spec, backend })
    t.teardown(() => reopened.close())
    await reopened.ready()
    t.alike((await reopened.get('drafts')).data.map((row) => row.text).sort(), ['kept', 'new'])
  }
})

test('set: a record with no prototype is captured before the write waits its turn', async (t) => {
  for (const backend of backends) {
    const { storage } = await make(t, backend)
    const input = Object.create(null)
    input.entropy = b4a.from('kept')
    const pending = storage.set('settings', input)
    input.entropy.fill(0)
    const { data } = await pending
    t.alike(data.entropy, b4a.from('kept'))
    data.entropy.fill(1)
    t.alike((await storage.get('settings')).data.entropy, b4a.from('kept'))
  }
})

test('constructor: a spec, a backend and a dir, a root or a store are required', (t) => {
  const dir = '/tmp/x'
  t.exception.all(() => new Storage(), /dir, root, or store is required/)
  t.exception.all(() => new Storage({ spec, backend: 'bee' }), /dir, root, or store is required/)
  for (const backend of backends) {
    t.exception.all(
      () => new Storage({ dir: '', spec, backend }),
      /dir, root, or store is required/
    )
    t.exception.all(() => new Storage({ dir, backend }), /spec\.database/)
  }
  t.exception.all(() => new Storage({ dir, spec }), /backend must be "rocks" or "bee"/)
  t.exception.all(() => new Storage({ dir, spec, backend: 'disk' }), /backend must be/)
})

for (const backend of backends) {
  test(`[${backend}] lifecycle: new Storage({ … }), ready opens it and close closes it, each once`, async (t) => {
    await lifecycle(t, new Storage({ dir: await t.tmp(), spec, backend }))
  })

  test(`[${backend}] backend reports correct value`, async (t) => {
    const { storage } = await make(t, backend)
    t.is(storage.backend, backend)
  })

  test(`[${backend}] store exposes a Corestore`, async (t) => {
    const { storage } = await make(t, backend)
    t.ok(storage.store)
    t.is(typeof storage.store.ready, 'function')
    t.is(typeof storage.store.get, 'function')
  })

  test(`[${backend}] suspend/resume: the store under it sleeps and wakes, with its rows kept`, async (t) => {
    const { storage } = await make(t, backend)
    await storage.put('drafts', { text: 'before' })
    const said = []
    for (const moment of ['suspend', 'resume']) {
      const real = storage.store[moment].bind(storage.store)
      storage.store[moment] = (...args) => {
        said.push(moment)
        return real(...args)
      }
    }

    await storage.suspend()
    await storage.resume()
    t.alike(said, ['suspend', 'resume'])
    await storage.put('drafts', { text: 'after' })
    const { data } = await storage.get('drafts')
    t.alike(data.map((row) => row.text).sort(), ['after', 'before'])
  })

  // ─── put / set on single ───────────────────────────────────────────────────

  test(`[${backend}] set on single: insert then overwrite`, async (t) => {
    const { storage } = await make(t, backend)
    const { db } = storage
    const { find } = db
    db.find = function (...args) {
      t.fail('a single row needs no range scan')
      return find.apply(this, args)
    }
    t.teardown(() => (db.find = find))
    await storage.set('settings', { entropy: b4a.from('a') })
    let r = await storage.get('settings')
    t.alike(r.data.entropy, b4a.from('a'))
    await storage.set('settings', { entropy: b4a.from('b') })
    r = await storage.get('settings')
    t.alike(r.data.entropy, b4a.from('b'))
  })

  test(`[${backend}] get on missing single returns null`, async (t) => {
    const { storage } = await make(t, backend)
    const { data } = await storage.get('settings')
    t.is(data, null)
  })

  test(`[${backend}] put on a single is INVALID: a single is written with set`, async (t) => {
    const { storage } = await make(t, backend)
    await t.exception(storage.put('settings', { entropy: b4a.from('x') }), /INVALID.*set/)
    t.is((await storage.get('settings')).data, null, 'nothing written')
  })

  // ─── put / set on collection ───────────────────────────────────────────────

  test(`[${backend}] put on collection: stamps id, createdAt, updatedAt`, async (t) => {
    const { storage } = await make(t, backend)
    const { data } = await storage.put('drafts', { text: 'hello' })
    t.is(typeof data.id, 'string')
    t.is(typeof data.createdAt, 'number')
    t.is(typeof data.updatedAt, 'number')
    t.is(data.text, 'hello')
  })

  test(`[${backend}] concurrent writes all land`, async (t) => {
    const { storage } = await make(t, backend)
    const ids = Array.from({ length: 20 }, (_, i) => `d${i}`)
    await Promise.all(ids.map((id) => storage.put('drafts', { id, text: id })))
    await Promise.all(ids.slice(0, 10).map((id) => storage.del('drafts', id)))
    const { data } = await storage.get('drafts')
    t.alike(data.map((d) => d.id).sort(), ids.slice(10).sort())
  })

  test(`[${backend}] queued merges see earlier writes and deletes in the same store`, async (t) => {
    const { storage, dir } = await make(t, backend)
    const { data: first } = await storage.put('drafts', { id: 'a', text: 'old' })
    await Promise.all([
      storage.set('drafts', { id: 'a', text: 'new' }),
      storage.set('drafts', { id: 'a' }),
      storage.put('drafts', { id: 'b', text: 'drop' }),
      storage.del('drafts', 'b')
    ])
    const { data } = await storage.get('drafts')
    t.alike(
      data.map((row) => row.text),
      ['new']
    )
    t.is(data[0].createdAt, first.createdAt)
    await storage.close()
    const again = new Storage({ dir, spec, backend })
    await again.ready()
    t.teardown(() => again.close())
    t.alike((await again.get('drafts')).data, data)
  })

  test(`[${backend}] a queued write owns its input bytes from the time it is called`, async (t) => {
    const { storage } = await make(t, backend)
    const entropy = b4a.from('keep')
    const written = storage.set('settings', { entropy })
    entropy.fill(0)
    const { data } = await written
    t.alike(data.entropy, b4a.from('keep'))
    data.entropy.fill(1)
    t.alike((await storage.get('settings')).data.entropy, b4a.from('keep'))
  })

  test(`[${backend}] concurrent sync updates preserve both markers and the room keys`, async (t) => {
    const { storage, dir } = await make(t, backend)
    const id = 'room'
    const publicKey = b4a.alloc(32, 1)
    const secretKey = b4a.alloc(64, 2)
    const told = b4a.from('devices')
    const stamp = b4a.from('mirrors')
    await storage.put('handle-keypairs', { id, publicKey, secretKey })
    await Promise.all([
      storage.set('handle-keypairs', { id, told }),
      storage.set('handle-keypairs', { id, stamp })
    ])
    await storage.close()
    const again = new Storage({ dir, spec, backend })
    await again.ready()
    t.teardown(() => again.close())
    const { data } = await again.get('handle-keypairs', id)
    t.alike(
      [data.publicKey, data.secretKey, data.told, data.stamp],
      [publicKey, secretKey, told, stamp]
    )
  })

  test(`[${backend}] put on collection: respects given id`, async (t) => {
    const { storage } = await make(t, backend)
    const { data } = await storage.put('drafts', { id: 'fixed-id', text: 'hi' })
    t.is(data.id, 'fixed-id')
  })

  test(`[${backend}] set on collection: insert then upsert by id`, async (t) => {
    const { storage } = await make(t, backend)
    const first = await storage.set('drafts', { id: 'x1', text: 'one' })
    t.is(first.data.id, 'x1')
    t.is(first.data.text, 'one')
    const created = first.data.createdAt
    await new Promise((r) => setTimeout(r, 5)) // ensure updatedAt differs
    const second = await storage.set('drafts', { id: 'x1', text: 'two' })
    t.is(second.data.text, 'two')
    t.is(second.data.createdAt, created)
    t.ok(second.data.updatedAt >= created)
  })

  test(`[${backend}] set merges with the existing row (does not wipe omitted fields)`, async (t) => {
    const { storage } = await make(t, backend)
    await storage.set('drafts', { id: 'd1', text: 'keep' })
    await storage.set('drafts', { id: 'd1' }) // set without text
    const { data } = await storage.get('drafts', 'd1')
    t.is(data.text, 'keep', 'omitted field preserved by merge — Database.set parity')
  })

  test(`[${backend}] set { upsert: false } leaves a missing row untouched`, async (t) => {
    const { storage } = await make(t, backend)
    const res = await storage.set('drafts', { id: 'ghost', text: 'x' }, { upsert: false })
    t.is(res, null, 'returns null instead of creating the row')
    t.is((await storage.get('drafts', 'ghost')).data, null, 'did not create the row')
  })

  // ─── get on collection ─────────────────────────────────────────────────────

  test(`[${backend}] get(name, id) returns row or null`, async (t) => {
    const { storage } = await make(t, backend)
    await storage.put('drafts', { id: 'a', text: 'A' })
    await storage.put('drafts', { id: 'b', text: 'B' })
    const r = await storage.get('drafts', 'a')
    t.is(r.data.id, 'a')
    t.is(r.data.text, 'A')
    const miss = await storage.get('drafts', 'nope')
    t.is(miss.data, null)
  })

  test(`[${backend}] get(name, query) returns paginated result`, async (t) => {
    const { storage } = await make(t, backend)
    for (let i = 0; i < 5; i++) {
      await storage.put('drafts', { id: `id-${i}`, text: `t${i}` })
    }
    const r = await storage.get('drafts', {})
    t.is(r.size, 5)
    t.is(r.total, 5)
    t.is(r.data.length, 5)
  })

  test(`[${backend}] an id with other conditions needs no scan`, async (t) => {
    const { storage } = await make(t, backend)
    await storage.put('drafts', { id: 'a', text: 'one' })
    await storage.put('drafts', { id: 'b', text: 'two' })
    const { db } = storage
    const { find } = db
    let scans = 0
    db.find = function (...args) {
      scans++
      return find.call(this, ...args)
    }
    t.teardown(() => (db.find = find))
    const one = (await storage.get('drafts', 'a')).data
    const get = (filter) => storage.get('drafts', { id: 'a', search: 'One', ...filter })
    t.alike(await get({ limit: 1 }), { data: [one], total: 1, size: 1 })
    t.alike(await get({ limit: 0 }), { data: [], total: 1, size: 0 })
    t.alike(await get({ id: 'gone' }), { data: [], total: 0, size: 0 })
    t.alike(await get({ lt: 'a' }), { data: [], total: 0, size: 0 })
    t.is(scans, 0)
  })

  test(`[${backend}] get(name, { limit }) honors limit`, async (t) => {
    const { storage } = await make(t, backend)
    for (let i = 0; i < 5; i++) {
      await storage.put('drafts', { id: `id-${i}`, text: `t${i}` })
    }
    const r = await storage.get('drafts', { limit: 2 })
    t.is(r.size, 2)
    t.is(r.total, null, 'a full page leaves the count to total: true, the read stops at the page')
    t.is((await storage.get('drafts', { limit: 2, total: true })).total, 5)
    t.is((await storage.get('drafts', { limit: 10 })).total, 5, 'a short page is the whole count')
  })

  // hyperdb ignores equality fields, so they must be applied in memory or a
  // a filtered get silently returns every row
  test(`[${backend}] get honors equality query fields`, async (t) => {
    const { storage } = await make(t, backend)
    await storage.put('drafts', { id: 'a', text: 'x' })
    await storage.put('drafts', { id: 'b', text: 'y' })
    await storage.put('drafts', { id: 'c', text: 'x' })

    const r = await storage.get('drafts', { text: 'x' })
    t.is(r.size, 2, 'only matching rows')
    t.is(r.total, 2, 'total counts matches, not the collection')
    t.ok(r.data.every((d) => d.text === 'x'))

    const limited = await storage.get('drafts', { text: 'x', limit: 1 })
    t.is(limited.size, 1, 'limit applies after the filter')
    t.is(limited.total, 2)

    t.is((await storage.get('drafts', { text: 'y' })).total, 1)
    t.is((await storage.get('drafts', { text: 'nope' })).total, 0)
  })

  // ─── del ───────────────────────────────────────────────────────────────────

  test(`[${backend}] del removes a row from collection`, async (t) => {
    const { storage } = await make(t, backend)
    await storage.put('drafts', { id: 'd1', text: 'gone' })
    await storage.del('drafts', 'd1')
    const r = await storage.get('drafts', 'd1')
    t.is(r.data, null)
  })

  test(`[${backend}] del on single clears it`, async (t) => {
    const { storage } = await make(t, backend)
    await storage.set('settings', { entropy: b4a.from('z') })
    await storage.del('settings')
    const { data } = await storage.get('settings')
    t.is(data, null)
  })

  // ─── total ─────────────────────────────────────────────────────────────────

  test(`[${backend}] total counts the rows`, async (t) => {
    const { storage } = await make(t, backend)
    t.is((await storage.get('drafts')).total, 0)
    await storage.put('drafts', { id: 'c1', text: 'a' })
    await storage.put('drafts', { id: 'c2', text: 'b' })
    t.is((await storage.get('drafts')).total, 2)
  })

  test(`[${backend}] exact totals stay local to each table, range and transaction`, async (t) => {
    const { storage } = await make(t, backend)
    for (const id of ['a', 'b', 'c']) await storage.put('drafts', { id, text: id })
    await storage.put('tasks', { id: 'one', title: 'task' })
    const query = { limit: 1, total: true }
    const total = async () => (await storage.get('drafts', query)).total
    t.is(await total(), 3)
    t.is((await storage.get('tasks', query)).total, 1)
    t.is((await storage.get('drafts', { ...query, gt: 'b' })).total, 1)
    t.is(await total(), 3)
    const search = { search: 'b', limit: 1 }
    t.is((await storage.get('drafts', search)).data[0].id, 'b')
    const tx = storage.db.transaction()
    try {
      await tx.delete('@cero/drafts', { id: 'b' })
      t.is((await readList(tx, windowed('@cero/drafts', {}, query))).total, 2)
      const plan = { path: '@cero/drafts', range: {}, rest: search }
      t.alike(await readList(tx, plan), { data: [], total: 0, size: 0 })
      t.is((await storage.get('drafts', search)).data[0].id, 'b')
      t.is(await total(), 3)
    } finally {
      await tx.close()
    }
    await storage.del('drafts', 'a')
    t.is(await total(), 2)
  })

  // ─── watch ─────────────────────────────────────────────────────────────────

  test(`[${backend}] watch emits initial snapshot then updates`, async (t) => {
    const { storage } = await make(t, backend)
    await storage.set('settings', { entropy: b4a.from('first') })

    const stream = storage.watch('settings')
    const observed = observe(t, stream, [
      (snap) => t.alike(snap.data.entropy, b4a.from('first')),
      (snap) => t.alike(snap.data.entropy, b4a.from('second'))
    ])

    await storage.set('settings', { entropy: b4a.from('second') })
    await observed

    stream.destroy()
  })

  test(`[${backend}] watch returns a Readable`, async (t) => {
    const { storage } = await make(t, backend)
    const stream = storage.watch('drafts', {})
    t.ok(stream instanceof Readable)
    stream.destroy()
  })

  test(`[${backend}] a watch torn down after close ends cleanly`, async (t) => {
    const { storage } = await make(t, backend)
    const stream = storage.watch('drafts')
    await new Promise((resolve) => stream.once('data', resolve))
    await storage.close()
    const closed = new Promise((resolve, reject) => {
      stream.once('error', reject)
      stream.once('close', resolve)
    })
    stream.destroy()
    await t.execution(closed, 'no throw from the unwatch')
  })

  // ─── persistence ───────────────────────────────────────────────────────────

  test(`[${backend}] persistence: data survives close + reopen`, async (t) => {
    const dir = await t.tmp()
    const s1 = new Storage({ dir, spec, backend })
    await s1.ready()
    await s1.put('drafts', { id: 'persists', text: 'hi' })
    await s1.set('settings', { entropy: b4a.from('keep') })
    await s1.close()

    const s2 = new Storage({ dir, spec, backend })
    await s2.ready()
    t.teardown(() => s2.close())
    const draft = await s2.get('drafts', 'persists')
    t.is(draft.data.text, 'hi')
    const settings = await s2.get('settings')
    t.alike(settings.data.entropy, b4a.from('keep'))
  })

  // ─── error cases ───────────────────────────────────────────────────────────

  test(`[${backend}] methods after close throw`, async (t) => {
    const dir = await t.tmp()
    const storage = new Storage({ dir, spec, backend })
    await storage.ready()
    await storage.close()
    await t.exception.all(() => storage.put('drafts', { text: 'no' }), /closed/i)
    await t.exception.all(() => storage.get('settings'), /closed/i)
  })

  test(`[${backend}] methods before ready throw NOT_READY`, async (t) => {
    const dir = await t.tmp()
    const storage = new Storage({ dir, spec, backend }) // constructed, never ready()
    await t.exception.all(() => storage.get('settings'), /not ready/i)
    await t.exception.all(() => storage.put('drafts', { text: 'x' }), /not ready/i)
    let code
    try {
      await storage.get('settings')
    } catch (e) {
      code = e.code
    }
    t.is(code, 'NOT_READY', 'a pre-ready read throws CeroError code NOT_READY')
  })

  test(`[${backend}] unknown collection name throws`, async (t) => {
    const { storage } = await make(t, backend)
    await t.exception.all(() => storage.put('nope', { text: 'x' }), /unknown ref/i)
    await t.exception.all(() => storage.get('nope'), /unknown ref/i)
  })
}

// ─── storageKey (encryption at rest) ─────────────────────────────────────────

async function diskContains(dir, needle) {
  const entries = await fs.promises.readdir(dir, { recursive: true, withFileTypes: true })
  for (const e of entries) {
    if (!e.isFile()) continue
    const buf = await fs.promises.readFile(path.join(e.parentPath, e.name))
    if (buf.includes(needle)) return true
  }
  return false
}

test('bee: storageKey encrypts rows at rest', async (t) => {
  const key = b4a.alloc(32, 7)
  const marker = 'plaintext-canary-for-at-rest-scan'

  const plainDir = await t.tmp()
  const plain = new Storage({ dir: plainDir, spec, backend: 'bee' })
  await plain.ready()
  await plain.put('drafts', { text: marker })
  await plain.close()
  t.ok(await diskContains(plainDir, marker), 'control: plaintext store leaks the marker')

  const dir = await t.tmp()
  const enc = new Storage({ dir, spec, storageKey: key, backend: 'bee' })
  await enc.ready()
  const { data } = await enc.put('drafts', { text: marker })
  await enc.close()
  t.absent(await diskContains(dir, marker), 'encrypted store does not leak the marker')

  const again = new Storage({ dir, spec, storageKey: key, backend: 'bee' })
  await again.ready()
  t.teardown(() => again.close())
  const back = await again.get('drafts', data.id)
  t.is(back.data?.text, marker, 'same key reopens and reads back')
})

test('bee: encrypted rows survive restarts, deletes and new writes', async (t) => {
  const dir = await t.tmp()
  const key = b4a.alloc(32, 7)
  const input = b4a.from(key)
  const first = new Storage({ dir, spec, storageKey: input, backend: 'bee' })
  input.fill(0)
  await first.ready()
  await first.put('tasks', { id: 'a', title: 'task a' })
  await first.put('tasks', { id: 'b', title: 'task b' })
  await first.close()

  const titles = async (storage) => (await storage.get('tasks')).data.map((row) => row.title)
  const storage = new Storage({ dir, spec, storageKey: key, backend: 'bee' })
  await storage.ready()
  t.alike(await titles(storage), ['task a', 'task b'], 'its rows are read')
  await storage.del('tasks', 'a')
  await storage.put('tasks', { id: 'c', title: 'task c' })
  await storage.close()

  const again = new Storage({ dir, spec, storageKey: key, backend: 'bee' })
  await again.ready()
  t.teardown(() => again.close())
  t.alike(await titles(again), ['task b', 'task c'], 'with what was deleted and written since')
})

test('bee: two storages on one store each read what the other wrote, and neither drops it', async (t) => {
  const root = new HypercoreStorage(await t.tmp(), { columnFamilies: ['cero/local'] })
  const store = new Corestore(root, { manifestVersion: 2 })
  t.teardown(async () => {
    await store.close()
    await root.close()
  })
  const ids = async (storage) => (await storage.get('tasks')).data.map((row) => row.id)
  const a = new Storage({ spec, store, backend: 'bee' })
  const b = new Storage({ spec, store, backend: 'bee' })
  await a.ready()
  await b.ready()
  await a.put('tasks', { id: 'a', title: 'from a' })
  await b.put('tasks', { id: 'b', title: 'from b' })
  t.alike(await ids(a), ['a', 'b'])
  t.alike(await ids(b), ['a', 'b'])
  await a.close()
  await b.close()

  const again = new Storage({ spec, store, backend: 'bee' })
  await again.ready()
  t.alike(await ids(again), ['a', 'b'], 'both rows kept')
  await again.close()
})

test('bee: wrong storageKey fails loud, never returns garbage', async (t) => {
  const dir = await t.tmp()
  const enc = new Storage({ dir, spec, storageKey: b4a.alloc(32, 7), backend: 'bee' })
  await enc.ready()
  await enc.put('drafts', { text: 'secret' })
  await enc.close()

  const wrong = new Storage({ dir, spec, storageKey: b4a.alloc(32, 8), backend: 'bee' })
  await t.exception.all(async () => {
    await wrong.ready()
    await wrong.get('drafts')
  })
  await wrong.close().catch(() => {})
})

test('bee: storage dir perms tightened to 0700', async (t) => {
  if (process.platform === 'win32') return t.pass('perms not enforced on windows')
  const { dir } = await make(t, 'bee')
  const mode = (await fs.promises.stat(dir)).mode & 0o777
  t.is(mode, 0o700)
})

test('bee: a store it opens keeps a small write buffer in memory, not 64 MB', async (t) => {
  const { storage } = await make(t, 'bee')
  const core = storage.store.get({ name: 'ballast' })
  await core.ready()
  const block = b4a.alloc(1024, 1)
  for (let i = 0; i < 16; i++) await core.append(new Array(1024).fill(block))
  const property = async (name) => Number(await storage.root.db.getProperty(`rocksdb.${name}`))
  await waitFor(async () => (await property('num-immutable-mem-table')) === 0)
  t.ok(
    (await property('cur-size-active-mem-table')) <= 2 * WRITE_BUFFER,
    '16 MB written, the memtable flushed'
  )
})

test('constructor: a storageKey is 32 bytes, on the bee backend alone', (t) => {
  const key = b4a.alloc(32, 1)
  t.exception.all(
    () => new Storage({ dir: '/tmp/x', spec, storageKey: key, backend: 'rocks' }),
    /bee backend/
  )
  t.exception.all(
    () => new Storage({ dir: '/tmp/x', spec, storageKey: b4a.alloc(16), backend: 'bee' }),
    /32 bytes/
  )
})

for (const backend of backends) {
  test(`[${backend}] get: search is a query operator, not an equality field`, async (t) => {
    const { storage } = await make(t, backend)
    await storage.put('drafts', { text: 'José writes hello' })
    await storage.put('drafts', { text: 'unrelated row' })

    const { data } = await storage.get('drafts', { search: 'jose' })
    t.is(data.length, 1, 'search matched by folded substring')
    t.is(data[0].text, 'José writes hello')

    t.is((await storage.get('drafts', { search: 'jose' })).total, 1, 'total honors search')

    const { data: none } = await storage.get('drafts', { search: 'zzz' })
    t.is(none.length, 0, 'no match comes back empty')

    // ids are random z32 strings: a term can occur in one, as CI showed once
    await storage.put('drafts', { id: 'yzzzy', text: 'plain' })
    const { data: byId } = await storage.get('drafts', { search: 'zzz' })
    t.is(byId.length, 0, 'the id is not searched')
  })
}

for (const backend of backends) {
  test(`[${backend}] get: equality on a bytes field matches by content`, async (t) => {
    const { storage } = await make(t, backend)
    const publicKey = b4a.alloc(32, 1)
    await storage.put('handle-keypairs', { id: 'a', publicKey, secretKey: b4a.alloc(64, 1) })
    await storage.put('handle-keypairs', {
      id: 'b',
      publicKey: b4a.alloc(32, 2),
      secretKey: b4a.alloc(64, 2)
    })

    const { data } = await storage.get('handle-keypairs', { publicKey: b4a.alloc(32, 1) })
    t.is(data.length, 1, 'a fresh buffer with the same bytes matches')
    t.is(data[0].id, 'a')
    t.is((await storage.get('handle-keypairs', { publicKey: b4a.alloc(32, 2) })).total, 1)
  })

  test(`[${backend}] get: id ranges and reverse apply with an equality field`, async (t) => {
    const { storage } = await make(t, backend)
    await storage.put('drafts', { id: 'a', text: 'x' })
    await storage.put('drafts', { id: 'b', text: 'y' })
    await storage.put('drafts', { id: 'c', text: 'x' })

    const { data: after } = await storage.get('drafts', { text: 'x', gt: 'a' })
    t.alike(
      after.map((d) => d.id),
      ['c'],
      'gt narrows the equality matches'
    )

    const { data: reversed } = await storage.get('drafts', { text: 'x', reverse: true })
    t.alike(
      reversed.map((d) => d.id),
      ['c', 'a'],
      'reverse orders the equality matches'
    )

    t.is((await storage.get('drafts', { text: 'x', lte: 'a' })).total, 1, 'total honors the range')
  })

  test(`[${backend}] get: an id range alone reaches hyperdb as a key`, async (t) => {
    const { storage } = await make(t, backend)
    await storage.put('drafts', { id: 'a', text: 'x' })
    await storage.put('drafts', { id: 'b', text: 'y' })
    await storage.put('drafts', { id: 'c', text: 'x' })

    const { data } = await storage.get('drafts', { gt: 'a' })
    t.alike(
      data.map((d) => d.id),
      ['b', 'c'],
      'gt without an equality field'
    )
    t.is((await storage.get('drafts', { lte: 'b' })).total, 2, 'total without an equality field')
  })

  test(`[${backend}] get: search and equality narrow the read before paging`, async (t) => {
    const { storage } = await make(t, backend)
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      await storage.put('drafts', { id, text: id === 'b' ? 'other' : 'yes' })
    }
    const { db } = storage
    const find = db.find.bind(db)
    db.find = (col, range) => {
      t.alike(range, { gte: { id: 'b' }, lt: { id: 'e' } })
      return find(col, range)
    }
    for (const where of [{ search: 'YES' }, { text: 'yes' }]) {
      const query = { ...where, gte: 'b', lt: 'e', limit: 1, reverse: true }
      const { data, total } = await storage.get('drafts', query)
      t.is(data[0].id, 'd')
      t.is(total, 2)
    }
  })

  test(`[${backend}] editing returned rows and bytes leaves the stored data intact across reopen`, async (t) => {
    const { storage, dir } = await make(t, backend)
    const entropy = b4a.from('original')
    await storage.set('settings', { entropy })
    for (const id of ['a', 'b', 'c', 'd']) await storage.put('drafts', { id, text: 'kept ' + id })
    const expected = await storage.get('drafts')
    const query = Object.freeze({ gte: 'b', lte: 'c', search: 'kept', reverse: true, limit: 1 })
    const { data, total } = await storage.get('drafts', query)
    t.is(total, 2)
    t.is(data[0].id, 'c')
    data[0].text = 'changed'
    data.pop()
    const settings = await storage.get('settings')
    settings.data.entropy.fill(0)
    t.alike((await storage.get('settings')).data.entropy, entropy)
    t.alike(await storage.get('drafts'), expected)
    await storage.close()
    const reopened = new Storage({ dir, spec, backend })
    t.teardown(() => reopened.close())
    await reopened.ready()
    t.alike((await reopened.get('settings')).data.entropy, entropy)
    t.alike(await reopened.get('drafts'), expected)
  })
}

for (const backend of backends) {
  test(`[${backend}] put: timestamps are the store's, createdAt survives a put over the id`, async (t) => {
    const { storage } = await make(t, backend)
    await storage.put('drafts', { id: 'd', text: 'a', createdAt: 0, updatedAt: 0 })
    const { data: first } = await storage.get('drafts', 'd')
    t.ok(first.createdAt > 0, 'a zero createdAt is not stored')
    await storage.put('drafts', { id: 'd', text: 'b', createdAt: 1, updatedAt: 1 })
    const { data: second } = await storage.get('drafts', 'd')
    t.is(second.createdAt, first.createdAt, 'createdAt is when the id was first written')
    t.ok(second.updatedAt > 1, 'updatedAt is now, not what the caller passed')
  })

  test(`[${backend}] put and set: an undeclared or a missing required field throws INVALID`, async (t) => {
    const { storage } = await make(t, backend)
    const writes = [
      storage.put('drafts', { txt: 'typo' }),
      storage.set('drafts', { id: 'd', txt: 'typo' }),
      storage.put('tasks', {}),
      storage.set('tasks', { id: 't' })
    ]
    for (const write of writes) t.is((await write.catch((e) => e)).code, 'INVALID')
    await storage.put('tasks', { id: 't', title: 'a' })
    t.is((await storage.set('tasks', { id: 't' })).data.title, 'a', 'a set may leave it out')
  })
}

for (const backend of backends) {
  test(`[${backend}] writes caught by a close land or reject CLOSED, never throw`, async (t) => {
    const { storage } = await make(t, backend)
    await storage.put('drafts', { id: 'd', text: 'a' })
    const writes = []
    for (let i = 0; i < 20; i++) {
      // a put over an id reads before it writes, so the close lands between the two
      const write =
        i % 2
          ? storage.put('drafts', { id: 'd', text: `t${i}` })
          : storage.set('drafts', { id: 'd', text: `s${i}` })
      writes.push(
        write.then(
          () => 'ok',
          (err) => err.code || err.message
        )
      )
    }
    await storage.close()
    const outcomes = await Promise.all(writes)
    t.ok(
      outcomes.every((o) => o === 'ok' || o === 'CLOSED'),
      outcomes.join(', ')
    )
  })
}
