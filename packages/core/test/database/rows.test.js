import test from 'brittle'
import b4a from 'b4a'

import { Database } from '../../src/database/index.js'
import { Identity } from '../../src/identity/index.js'
import { STATUS } from '../../src/lib/constants.js'
import { clone } from '../../src/lib/query.js'
import { follow } from '../../src/lib/wait.js'
import { liveList, plan } from '../../src/database/rows.js'
import { collect, makeStore, once, waitFor } from '../helpers/index.js'
import { spec } from '../fixtures/spec/index.js'

const byBytes = (a, b) => b4a.compare(b4a.from(a), b4a.from(b))

async function bootstrapped(t) {
  const { store } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const identity = new Identity()
  await identity.ready()
  const db = new Database({ store, identity, spec, encryptionKey: Identity.randomBytes(32) })
  await db.ready()
  t.teardown(() => db.close().catch(() => {}), { order: 5 })
  await db.bootstrap({ name: 'first', isMobile: false })
  return { db }
}

function reads(t, view, path = '@cero/records') {
  const { find } = view
  const paths = []
  view.find = function (col, ...args) {
    if (col.startsWith(path)) paths.push(col)
    return find.call(this, col, ...args)
  }
  t.teardown(() => (view.find = find))
  return paths
}

test('get: point filters and empty pages skip copying bytes the caller will never see', async (t) => {
  const { db } = await bootstrapped(t)
  const view = {
    get: async () => ({
      id: 'a',
      text: 'kept',
      get attachment() {
        throw new Error('unused attachment copied')
      }
    })
  }
  const query = { id: 'a', text: 'other' }
  t.alike(await db._read(view, 'messages', query), { data: [], total: 0, size: 0 })
  t.alike(await db._read(view, 'messages', { id: 'a', limit: 0 }), { data: [], total: 1, size: 0 })
})

test('get and watch: an id in a filter reads one key and still returns a filtered list', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('records', { id: 'a', text: 'match' })
  await db.put('records', { id: 'b', text: 'other' })
  const paths = reads(t, db.view)
  const query = { id: 'a', search: 'MATCH', gte: 'a', limit: 1, reverse: true }
  const expected = { data: [(await db.get('records', 'a')).data], total: 1, size: 1 }
  t.alike(await db.get('records', query), expected)
  t.alike(await db.get('records', { ...query, limit: 0 }), { data: [], total: 1, size: 0 })
  for (const filter of [{ id: 'missing' }, { gt: 'a' }, { text: 'other' }, { search: 'none' }]) {
    t.alike(await db.get('records', { ...query, ...filter }), { data: [], total: 0, size: 0 })
  }
  await t.exception(db.get('records', { id: 'missing', fields: 'text' }), /INVALID/)
  const stream = db.watch('records', query)
  t.teardown(() => stream.destroy())
  const it = stream[Symbol.asyncIterator]()
  t.alike((await it.next()).value, expected)
  await db.set('records', { id: 'a', text: 'gone' })
  t.alike((await it.next()).value, { data: [], total: 0, size: 0 })
  t.alike(paths, [])
})

test('get: an exact position uses the collection index before filtering and paging', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('records', { id: 'z', text: 'first' })
  await db.put('records', { id: 'a', text: 'second' })
  const { data: row } = await db.get('records', 'a')
  const paths = reads(t, db.view)
  const query = { index: row.index, search: 'second', reverse: true, limit: 1 }
  t.alike(await db.get('records', query), { data: [row], total: 1, size: 1 })
  t.alike(await db.get('records', { ...query, limit: 0 }), { data: [], total: 1, size: 0 })
  t.alike(await db.get('records', { ...query, text: 'first' }), { data: [], total: 0, size: 0 })
  t.alike(paths, Array(3).fill('@cero/records-index'))
})

test('get: separated statuses skip gaps and page in insertion order across index ranges', async (t) => {
  const { db } = await bootstrapped(t)
  const { JOINING, IN, DENIED, CANCELLED } = STATUS
  const { view } = db
  const key = b4a.alloc(32, 1)
  for (const [id, status] of [
    ['z', CANCELLED],
    ['b', JOINING],
    ['skip', DENIED],
    ['a', IN],
    ['c', CANCELLED]
  ]) {
    await db.put('handles', { id, type: 'team', key, status })
  }
  const ranges = []
  const { find } = view
  view.find = function (path, range) {
    ranges.push([path, range.gte, range.lte])
    return find.call(this, path, range)
  }
  t.teardown(() => (view.find = find))
  const status = Object.freeze([CANCELLED, IN, JOINING, CANCELLED])
  const query = Object.freeze({ status, type: 'team', reverse: true, total: true, limit: 2 })
  const result = await db.get('handles', query)
  t.alike(
    result.data.map((row) => row.id),
    ['c', 'a']
  )
  t.is(result.total, 4)
  t.alike(ranges, [
    ['@cero/handles-type', { type: 'team', status: JOINING }, { type: 'team', status: IN }],
    ['@cero/handles-type', { type: 'team', status: CANCELLED }, { type: 'team', status: CANCELLED }]
  ])
  result.data[0].key.fill(0)
  for await (const page of db.watch('handles', query)) {
    t.alike(page.data[0].key, key)
    t.alike(page, await db.get('handles', query))
    break
  }
  ranges.length = 0
  const many = [0, 2, 4, 6, 8, IN, 12, DENIED, 18, 20, 22]
  const selected = await db.get('handles', { status: many })
  t.is(ranges.length, 8, 'a long list opens at most eight index scans')
  t.alike(
    selected.data.map((row) => row.id),
    ['skip', 'a'],
    'the last range still excludes gaps'
  )
})

test('get: a filtered range reads only the interval, then orders and counts its matches', async (t) => {
  const { db } = await bootstrapped(t)
  for (const id of ['d', 'a', 'c', 'b', 'e']) {
    await db.put('records', { id, text: id === 'b' ? 'other' : 'Café' })
  }
  const query = { gt: 'a', lte: 'd', search: 'cafe', limit: 1 }
  const result = await db.get('records', query)
  t.is(result.total, 2)
  t.is(result.data[0].id, 'd', 'insertion order survives the bounded read')
  t.is((await db.get('records', { ...query, reverse: true })).data[0].id, 'c')
  t.alike(plan(db.ref('records'), query).range, { gt: { id: 'a' }, lte: { id: 'd' } })
  const equality = { gte: 'b', lt: 'e', text: 'Café', limit: 1 }
  t.alike(plan(db.ref('records'), equality).range, { gte: { id: 'b' }, lt: { id: 'e' } })
  t.is((await db.get('records', equality)).total, 2)
})

test('get: filtered bounds compare strings even when byte order differs', async (t) => {
  const { db } = await bootstrapped(t)
  for (const id of ['a', '😀', '\ue000']) await db.put('messages', { id, text: 'yes' })
  const query = { gt: '😀', limit: 1 }
  for (const where of [{ text: 'yes' }, { search: 'yes' }]) {
    const result = await db.get('messages', { ...where, ...query })
    t.alike(
      result.data.map((row) => row.id),
      ['\ue000']
    )
    t.is(result.total, 1)
  }
})

test('get: repeated searches share one scan and return independent pages until a write', async (t) => {
  const { db } = await bootstrapped(t)
  const attachment = b4a.from('saved')
  for (const id of ['c', 'a', 'b']) await db.put('messages', { id, text: 'Café ' + id, attachment })
  const paths = reads(t, db.view, '@cero/messages')
  const query = { search: 'cafe', fields: ['text'], limit: 1 }
  const fields = ['text']
  const reading = db.get('messages', { fields, search: 'cafe', limit: 2 })
  fields[0] = 'id'
  const first = await reading
  t.is(first.total, 3)
  first.data[0].attachment.fill(0)
  first.data.pop()
  const last = await db.get('messages', { ...query, reverse: true })
  t.is(last.data[0].id, 'b')
  t.is(last.total, 3)
  last.data[0].text = 'edited'
  const all = await db.get('messages', { ...query, limit: 3 })
  t.alike(
    all.data.map((row) => row.id),
    ['c', 'a', 'b']
  )
  t.alike(all.data[0].attachment, attachment)
  t.is(all.data[2].text, 'Café b')
  t.alike(paths, ['@cero/messages'])
  t.is((await db.get('messages', { ...query, fields })).total, 0)
  t.is((await db.get('messages', { ...query, gt: 'b' })).total, 1)
  t.is((await db.get('messages', query)).total, 3)
  await db.set('messages', { id: 'c', text: 'gone' })
  t.is((await db.get('messages', query)).data[0].id, 'a')
  await db.del('messages', 'a')
  t.is((await db.get('messages', query)).total, 1)
  await db.put('messages', { id: 'd', text: 'cafe' })
  t.is((await db.get('messages', query)).total, 2)
})

test('a search larger than the saved ID list keeps its entire result and order', async (t) => {
  const { db } = await bootstrapped(t)
  const ids = Array.from({ length: 65 }, (_, i) => String(i))
  await db.tx(async (tx) => {
    for (const id of ids) await tx.put('records', { id, text: 'match' })
    await tx.put('messages', { id: 'other', text: 'match' })
  })
  const query = { search: 'match', fields: ['text'] }
  const paths = reads(t, db.view)
  t.is((await db.get('messages', query)).total, 1)
  t.is((await db.get('records', { ...query, limit: 0 })).total, ids.length)
  const all = await db.get('records', { ...query, reverse: true })
  t.alike(
    all.data.map((row) => row.id),
    ids.toReversed()
  )
  t.is(paths.length, 2, 'large searches do not retain their keys')
})

test('exact totals follow the view and only count a whole collection once', async (t) => {
  const { db } = await bootstrapped(t)
  for (const id of ['c', 'a', 'b']) await db.put('records', { id, text: id })
  const paths = reads(t, db.view)
  const query = { limit: 1, total: true }
  const first = await db.get('records', query)
  const last = await db.get('records', { ...query, reverse: true, limit: 2 })
  t.alike([first.total, last.total], [3, 3])
  t.alike([first.data[0].id, last.data[0].id], ['c', 'b'])
  t.is(paths.filter((path) => path === '@cero/records').length, 1)
  t.is((await db.get('records', { ...query, lt: 'c' })).total, 2)
  t.is((await db.get('records', { ...query, limit: 0 })).total, 3)
  t.is((await db.get('records', { limit: 1 })).total, null)
  await db.del('records', 'b')
  t.is((await db.get('records', query)).total, 2)
  await db.put('records', { id: 'd', text: 'd' })
  t.is((await db.get('records', query)).total, 3)
})

test('get: a watched collection already has the rows and total of an ordered page', async (t) => {
  const { db } = await bootstrapped(t)
  for (const id of ['c', 'a', 'b']) await db.put('records', { id, text: id })
  const stream = db.watch('records')
  t.teardown(() => stream.destroy())
  await stream[Symbol.asyncIterator]().next()
  const paths = reads(t, db.view)
  const query = { reverse: true, limit: 2, total: true }
  const page = await db.get('records', query)
  t.is(page.total, 3)
  t.alike(
    page.data.map((row) => row.id),
    ['b', 'a']
  )
  page.data[0].text = 'changed by caller'
  t.is((await db.get('records', query)).data[0].text, 'b')
  await db.del('records', 'b')
  t.is((await db.get('records', query)).total, 2)
  t.alike(await db.get('records', { limit: 0, total: true }), { data: [], total: 2, size: 0 })
  t.is(
    (await db.get('records', { limit: 1 })).total,
    null,
    'full pages still skip an unasked count'
  )
  t.is((await db.get('records', { limit: 5 })).total, 2)
  t.alike(paths, [])
})

test('a filtered watch shares its matches across pages until the last reader leaves', async (t) => {
  const { db } = await bootstrapped(t)
  for (const id of ['c', 'a', 'b']) await db.put('records', { id, text: 'Café ' + id })
  const paths = reads(t, db.view)
  const query = { search: 'cafe', fields: ['text'] }
  const first = db.watch('records', { ...query, limit: 1 })
  const last = db.watch('records', { fields: ['text'], search: 'cafe', reverse: true, limit: 2 })
  t.teardown(() => {
    first.destroy()
    last.destroy()
  })
  const [a, b] = await Promise.all(
    [first, last].map((stream) => stream[Symbol.asyncIterator]().next())
  )
  t.is(a.value.data[0].id, 'c')
  t.is(b.value.data[0].id, 'b')
  a.value.data[0].text = 'edited'
  const page = await db.get('records', { ...query, limit: 2, total: true })
  t.is(page.total, 3)
  t.is(page.data[0].text, 'Café c')
  page.data[1].text = 'changed'
  t.is(b.value.data[1].text, 'Café a')
  first.destroy()
  await db.set('records', { id: 'a', text: 'other' })
  await db.del('records', 'b')
  const result = await db.get('records', query)
  t.is(result.total, 1)
  t.is(result.data[0].id, 'c')
  t.alike(paths, ['@cero/records'], 'one initial scan for both streams and every page')
  last.destroy()
  await db.get('records', query)
  t.is(paths.length, 2, 'the last destroy releases the list')
})

test('a watch keeps its original fields and never supplies a different filter', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('records', { id: 'match', text: 'other' })
  await db.put('records', { id: 'other', text: 'match' })
  const fields = ['text']
  const stream = db.watch('records', { fields, search: 'match' })
  t.teardown(() => stream.destroy())
  fields[0] = 'id'
  const first = (await stream[Symbol.asyncIterator]().next()).value
  t.is(first.data[0].id, 'other')
  const byId = await db.get('records', { fields, search: 'match' })
  t.is(byId.data[0].id, 'match')
  await db.put('records', { id: 'new', text: 'match' })
  t.is((await db.get('records', { search: 'match', fields: ['text'] })).total, 2)
  t.is((await db.get('records', { search: 'other', fields: ['text'] })).total, 1)
})

test('reads and watches keep byte and non-finite filters separate from null', async (t) => {
  const { db } = await bootstrapped(t)
  const attachment = b4a.from('saved')
  await db.put('messages', { id: 'plain', text: 'plain' })
  await db.put('messages', { id: 'file', text: 'file', attachment })
  const reading = db.get('messages', { search: 'file', attachment })
  const plain = db.watch('messages', { attachment: null })
  const file = db.watch('messages', { attachment })
  t.teardown(() => {
    plain.destroy()
    file.destroy()
  })
  attachment.fill(0)
  t.is((await reading).data[0]?.id, 'file')
  const ids = async (stream) =>
    (await stream[Symbol.asyncIterator]().next()).value.data.map((row) => row.id)
  t.alike(await ids(plain), ['plain'])
  t.alike(await ids(file), ['file'])
  t.is((await db.get('messages', { attachment: NaN })).total, 0)
  t.is((await db.get('messages', { attachment })).total, 0)
})

test('single records use their key even with a watch and after deletion', async (t) => {
  const { db } = await bootstrapped(t)
  const scans = reads(t, db.view, '@cero/profile')
  const stream = db.watch('profile')
  t.teardown(() => stream.destroy())
  const iter = stream[Symbol.asyncIterator]()
  t.alike((await iter.next()).value, { data: null })
  await db.set('profile', { name: 'first', avatar: b4a.from('saved') })
  const { data } = (await iter.next()).value
  data.avatar.fill(0)
  t.alike((await db.get('profile')).data.avatar, b4a.from('saved'))
  await db.del('profile')
  t.alike((await iter.next()).value, { data: null })
  t.alike(scans, [])
})

test('watch: editing a result cannot corrupt another reader or hide a deletion', async (t) => {
  const { db } = await bootstrapped(t)
  for (const id of ['a', 'b', 'c']) await db.put('records', { id, text: id })
  const streams = [db.watch('records'), db.watch('records')]
  for (const stream of streams) t.teardown(() => stream.destroy())
  const [first, second] = streams.map((stream) => stream[Symbol.asyncIterator]())
  const edited = (await first.next()).value.data
  const kept = (await second.next()).value.data
  edited[1].text = 'changed'
  edited[1].id = 'wrong'
  edited.reverse().pop()
  const query = { limit: 3, total: true }
  t.alike(await db.get('records', query), await db._read(db.view, 'records', query))
  t.is(kept[1].text, 'b')
  await db.del('records', 'b')
  const after = (await second.next()).value
  t.alike(after, await db._read(db.view, 'records'))
  t.alike(
    kept.map((row) => row.id),
    ['a', 'b', 'c'],
    'the older snapshot stays intact'
  )
  t.is(after.data[1], kept[2], 'an unchanged row keeps its identity in this stream')
})

test('get: byte fields from a watched collection cannot change a cached key', async (t) => {
  const { db } = await bootstrapped(t)
  const key = b4a.alloc(32, 7)
  await db.put('handles', { id: 'room', type: 'room', key })
  const stream = db.watch('handles')
  t.teardown(() => stream.destroy())
  const seen = (await stream[Symbol.asyncIterator]().next()).value.data
  const { data } = await db.get('handles')
  data[0].key.fill(3)
  t.alike(seen[0].key, key)
  seen[0].key.fill(4)
  t.alike((await db.get('handles')).data[0].key, key)
  t.alike((await db.get('handles', 'room')).data.key, key)
})

test('reads and change feeds cannot write through a byte field into the view', async (t) => {
  const { db } = await bootstrapped(t)
  const attachment = b4a.from('original')
  await db.put('messages', { id: 'a', text: 'yes', attachment })
  const feed = db.changes('messages')
  t.teardown(() => feed.destroy())
  const reads = [
    async () => (await db.get('messages', 'a')).data,
    async () => (await db.get('messages', { gte: 'a', search: 'yes' })).data[0],
    async () => (await db.since('messages', 'first')).changes[0].next,
    async () => (await feed[Symbol.asyncIterator]().next()).value.changes[0].next
  ]
  for (const read of reads) {
    const row = await read()
    row.attachment.fill(0)
    t.alike((await db.get('messages', 'a')).data.attachment, attachment)
  }
})

test('changes: the filter is fixed when the subscription starts', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('records', { id: 'a', text: 'first' })
  const where = { text: 'first' }
  const stream = db.changes('records', where)
  t.teardown(() => stream.destroy())
  where.text = 'second'
  const { value } = await stream[Symbol.asyncIterator]().next()
  t.alike(
    value.changes.map(({ next }) => next.id),
    ['a']
  )
})

test('watch: an unchanged view needs no diff, and a changed one keeps untouched rows', async (t) => {
  const key = b4a.alloc(32)
  let length = 1
  let reads = 0
  const a = { id: 'a', index: 1, text: 'first' }
  const b = { id: 'b', index: 2, text: 'second' }
  const next = { ...a, text: 'edited' }
  const view = {
    engine: { head: () => ({ key, length }) },
    find: () => ({ toArray: async () => [a, b] }),
    snapshot: () => ({
      diff(_, { from }) {
        reads++
        return from.length === length ? [] : [{ left: a, right: next }]
      },
      close: async () => {}
    })
  }
  const read = liveList('@cero/records', null)
  const initial = await read(view)
  await read(view)
  t.is(reads, 0, 'nothing moved')
  // An edit in place needs neither to remove a slot nor to add one.
  Object.seal(initial.rows)
  length++
  const { rows } = await read(view)
  t.is(reads, 1)
  t.is(rows[0], next)
  t.is(rows[1], b)
})

test('watch: a list kept from the rows that changed, and a get served from it, read as the view does after every write', async (t) => {
  const { db } = await bootstrapped(t)
  const watched = [
    ['records', undefined],
    ['records', {}],
    ['records', { reverse: true }],
    ['records', { search: 'a' }],
    ['records', { search: 'b', reverse: true }],
    ['records', { text: 'ab' }],
    ['records', { search: 'a', limit: 2 }],
    ['records', { search: 'a', limit: 2, reverse: true }],
    ['records', { limit: 3 }],
    ['records', { reverse: true, limit: 3, total: true }],
    ['records', { gte: '9', lt: 'z', search: 'a', reverse: true, limit: 2 }],
    ['handles', undefined],
    ['handles', { type: 'room', reverse: true }]
  ]
  const latest = watched.map(() => null)
  for (const [i, [name, query]] of watched.entries()) {
    const stream = db.watch(name, query)
    t.teardown(() => stream.destroy())
    stream.on('data', (snap) => (latest[i] = snap))
  }
  const agree = async () => {
    for (const [i, [name, query]] of watched.entries()) {
      const want = JSON.stringify(await db._read(db.view, name, query))
      if (JSON.stringify(await db.get(name, query)) !== want) {
        t.fail(`get ${name} ${JSON.stringify(query)} reads other than the view`)
        return false
      }
      const same = () => JSON.stringify(latest[i]) === want || null
      if (await waitFor(same, { timeout: 3000 }).catch(() => false)) continue
      t.fail(`${name} ${JSON.stringify(query)} reads other than the view`)
      return false
    }
    return true
  }

  let seed = 11
  const pick = (list) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return list[(seed >>> 16) % list.length]
  }
  const ids = ['a', 'A', 'z', '10', '9', 'é', 'ñandú', '😀', 'ｆ', 'aa']
  const texts = ['ab', 'ba', 'a', 'b', 'cab', 'x']
  const has = async (name, id) => !!(await db.get(name, id)).data
  for (let round = 0; round < 120; round++) {
    const id = pick(ids)
    const text = pick(texts)
    const act = pick(['new', 'over', 'set', 'del', 'many', 'handle', 'unhandle'])
    if (act === 'new') await db.put('records', { text })
    if (act === 'over') await db.put('records', { id, text })
    if (act === 'set' && (await has('records', id))) await db.set('records', { id, text })
    if (act === 'del' && (await has('records', id))) await db.del('records', id)
    if (act === 'many') {
      const other = pick(ids)
      const gone = other !== id && (await has('records', other))
      await db.tx(async (tx) => {
        await tx.put('records', { id, text })
        await tx.put('records', { text: text + 'a' })
        if (gone) await tx.del('records', other)
      })
    }
    if (act === 'handle') {
      await db.put('handles', { id, type: pick(['room', 'team']), key: b4a.alloc(32) })
    }
    if (act === 'unhandle' && (await has('handles', id))) await db.del('handles', id)
    if (!(await agree())) return
  }
  t.ok((await db.get('records')).data.length > 5, 'rows were written')
  t.ok((await db.get('handles')).data.length > 2, 'and handles')
})

test('watch: a list reads its collection once, then only the rows that changed', async (t) => {
  const { db } = await bootstrapped(t)
  for (let i = 0; i < 20; i++) await db.put('records', { text: `r${i}` })
  let length = 0
  const streams = [db.watch('records'), db.watch('records', { search: 'r1' })]
  for (const stream of streams) t.teardown(() => stream.destroy())
  streams[0].on('data', ({ data }) => (length = data.length))
  streams[1].resume()
  await waitFor(() => length === 20 || null)

  let whole = 0
  const View = db.view.constructor
  const find = View.prototype.find
  View.prototype.find = function (path, ...rest) {
    if (path === '@cero/records') whole++
    return find.call(this, path, ...rest)
  }
  t.teardown(() => (View.prototype.find = find))
  for (let i = 0; i < 10; i++) await db.put('records', { text: `more${i}` })
  await waitFor(() => length === 30 || null)
  t.is(whole, 0, 'ten writes later, no read of the whole collection')
})

test('watch: rows with one index sit by id as the view sorts ids, by their bytes', async (t) => {
  const key = b4a.alloc(32)
  let length = 1
  let stored = [{ id: 'z' }, { id: 'ｆ' }]
  let changed = []
  const view = {
    engine: { head: () => ({ key, length }) },
    find: () => ({ toArray: async () => stored.slice() }),
    snapshot: () => ({
      diff: () => changed.map((row) => ({ left: null, right: row })),
      close: async () => {}
    })
  }
  const list = liveList('@cero/any', null)
  const ids = async () => (await list(view)).rows.map((row) => row.id)
  t.alike(await ids(), ['z', 'ｆ'])

  changed = [{ id: '😀' }, { id: 'A' }]
  stored = [...stored, ...changed].sort((a, b) => byBytes(a.id, b.id))
  length++
  t.alike(
    await ids(),
    ['A', 'z', 'ｆ', '😀'],
    'the emoji after the full-width letter, where plain strings sort it before'
  )
})

test('watch: a list that fell behind reads its own changes, not what another list just read', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('records', { text: 'first' })
  const ahead = liveList('@cero/records', null)
  const behind = liveList('@cero/records', null)
  await ahead(db.view)
  await behind(db.view)

  await db.put('records', { text: 'second' })
  await ahead(db.view)
  await db.put('records', { text: 'third' })
  const { rows } = await behind(db.view)
  t.alike(
    rows.map((row) => row.text),
    ['first', 'second', 'third']
  )
})

test('watch: a list with a limit says nothing when a row past its window changes', async (t) => {
  const { db } = await bootstrapped(t)
  const rows = []
  for (let i = 0; i < 5; i++) rows.push((await db.put('records', { text: `r${i}` })).data)
  const seen = []
  const stream = db.watch('records', { search: 'r', limit: 2 })
  t.teardown(() => stream.destroy())
  stream.on('data', ({ data }) => seen.push(data.map((row) => row.text)))
  await waitFor(() => seen.length === 1 || null)

  await db.set('records', { id: rows[4].id, text: 'r4 again' })
  await db.set('records', { id: rows[0].id, text: 'r0 again' })
  await waitFor(() => seen.at(-1)[0] === 'r0 again' || null)
  t.alike(seen, [
    ['r0', 'r1'],
    ['r0 again', 'r1']
  ])
})

test('watch: a list goes on from a view built again, and does not say the same rows twice', async (t) => {
  const { db } = await bootstrapped(t)
  for (let i = 0; i < 3; i++) await db.put('records', { text: `r${i}` })
  const seen = []
  const stream = db.watch('records')
  t.teardown(() => stream.destroy())
  stream.on('data', ({ data }) => seen.push(data.length))
  await waitFor(() => seen.length === 1 || null)

  await db._replica._rebuild()
  await db.put('records', { text: 'after' })
  await waitFor(() => seen.at(-1) === 4 || null)
  t.alike(seen, [3, 4])
})

test('watch: reads of one list run one at a time, so a row that moved is not kept twice', async (t) => {
  const key = b4a.alloc(32)
  const still = { id: 'y', index: 3 }
  const moved = { 1: { id: 'x', index: 1 }, 2: { id: 'x', index: 5 }, 3: { id: 'x', index: 9 } }
  let length = 1
  let diffs = 0
  let open = null
  const gate = new Promise((resolve) => (open = resolve))
  const view = {
    engine: { head: () => ({ key, length }) },
    find: () => ({ toArray: async () => [moved[length], still] }),
    snapshot: () => {
      const to = length
      return {
        diff: async function* (col, { from }) {
          diffs++
          await gate
          yield { left: moved[from.length], right: moved[to] }
        },
        close: async () => {}
      }
    }
  }
  const list = liveList('@cero/any', null)
  await list(view)

  length = 2
  const first = list(view)
  while (diffs === 0) await null
  length = 3
  const second = list(view)
  for (let i = 0; i < 20; i++) await null
  open()
  await first
  t.alike((await second).rows, [still, moved[3]])
})

test('get: a whole read is served from the rows a live list keeps, while one does', async (t) => {
  const { db } = await bootstrapped(t)
  for (let i = 0; i < 5; i++) await db.put('records', { text: `r${i}` })
  let whole = 0
  const View = db.view.constructor
  const find = View.prototype.find
  View.prototype.find = function (path, ...rest) {
    if (path === '@cero/records') whole++
    return find.call(this, path, ...rest)
  }
  t.teardown(() => (View.prototype.find = find))
  const texts = async (query) => (await db.get('records', query)).data.map((row) => row.text)

  await texts()
  t.is(whole, 1, 'with no list, from the view')

  let length = 0
  const streams = [db.watch('records'), db.watch('records', { reverse: true })]
  streams[0].on('data', ({ data }) => (length = data.length))
  streams[1].resume()
  await waitFor(() => length === 5 || null)
  await db.put('records', { text: 'r5' })
  whole = 0
  t.alike(await texts(), ['r0', 'r1', 'r2', 'r3', 'r4', 'r5'], 'a write is read right after it')
  t.alike(await texts({ search: 'r5' }), ['r5'])
  t.alike(await texts({ reverse: true, limit: 2 }), ['r5', 'r4'])
  streams[0].destroy()
  await texts()
  t.is(whole, 0, 'with a list, no read of the whole collection')

  streams[1].destroy()
  await texts()
  t.is(whole, 1, 'the lists gone, from the view again')
})

test('watch: a list says nothing when a write changes no row it keeps', async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('records', { text: 'match' })
  const seen = []
  const stream = db.watch('records', { search: 'match' })
  t.teardown(() => stream.destroy())
  stream.on('data', ({ data }) => seen.push(data.length))
  await waitFor(() => seen.length === 1 || null)

  await db.put('records', { text: 'other' })
  await db.put('records', { text: 'match too' })
  await waitFor(() => seen.at(-1) === 2 || null)
  t.alike(seen, [1, 2])
})

test("get: rows served from a live list are the caller's to change", async (t) => {
  const { db } = await bootstrapped(t)
  await db.put('records', { text: 'kept' })
  const seen = []
  const stream = db.watch('records')
  t.teardown(() => stream.destroy())
  stream.on('data', ({ data }) => seen.push(data))
  await waitFor(() => seen.length === 1 || null)

  const { data } = await db.get('records')
  data[0].text = 'changed by the caller'
  t.is((await db.get('records')).data[0].text, 'kept')
  t.is(seen[0][0].text, 'kept')

  const nested = { list: [{ a: 1 }], bytes: b4a.from('b') }
  const copy = clone(nested)
  copy.list[0].a = 2
  copy.list.push({ a: 3 })
  t.alike(nested.list, [{ a: 1 }], 'lists and rows inside a row are copied too')
  copy.bytes.fill(0)
  t.alike(nested.bytes, b4a.from('b'), 'byte buffers have independent storage')
})

test('put and set keep the row and bytes supplied when the write started', async (t) => {
  const { db } = await bootstrapped(t)
  for (const verb of ['put', 'set']) {
    const row = { id: verb, text: 'first', attachment: b4a.from('original') }
    const writing = db[verb]('messages', row)
    row.text = 'later'
    row.attachment.fill(0)
    const { data } = await writing
    t.is(data.text, 'first')
    t.alike(data.attachment, b4a.from('original'))
    const stored = await db.get('messages', verb)
    t.is(stored.data.text, 'first')
    t.alike(stored.data.attachment, b4a.from('original'))
  }
})

test('tx keeps the queued operation separate from its returned row', async (t) => {
  const { db } = await bootstrapped(t)
  await db.tx(async (tx) => {
    const row = { id: 'queued', text: 'keep', attachment: b4a.from('original') }
    const { data } = await tx.put('messages', row)
    data.text = 'changed'
    data.attachment.fill(0)
    t.alike(row.attachment, b4a.from('original'))
  })
  const { data } = await db.get('messages', 'queued')
  t.is(data.text, 'keep')
  t.alike(data.attachment, b4a.from('original'))
})

test('write captures the batch before the caller can reuse the rows or the array', async (t) => {
  const { db } = await bootstrapped(t)
  const row = { id: 'saved', text: 'initial', attachment: b4a.from('before') }
  const ops = [['add-messages', row]]
  const writing = db.write(ops)
  row.text = 'after'
  row.attachment.fill(0)
  ops.length = 0
  await writing
  const { data } = await db.get('messages', 'saved')
  t.is(data.text, 'initial')
  t.alike(data.attachment, b4a.from('before'))
})

test('follow keeps touches during a read and stops reading when destroyed', async (t) => {
  const first = Promise.withResolvers()
  const started = Promise.withResolvers()
  let touch
  let stops = 0
  let reads = 0
  const stream = follow(
    (mark) => {
      touch = mark
      return () => stops++
    },
    async () => {
      if (++reads > 1) return reads
      started.resolve()
      return first.promise
    }
  )
  const seen = collect(stream, 1)
  await started.promise
  touch()
  touch()
  first.resolve(null)
  t.alike(await seen, [2])
  const closed = once(stream, 'close')
  stream.destroy()
  await closed
  t.is(stops, 1)
  t.is(reads, 2)
})
