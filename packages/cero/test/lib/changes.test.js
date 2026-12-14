import test from 'brittle'
import b4a from 'b4a'
import { Readable } from 'streamx'
import { Snapshots } from '../../src/lib/changes.js'

test('snapshots close their source and forward failures to the reader', async (t) => {
  const source = new Readable()
  const stream = new Snapshots().follow(source)
  const it = stream[Symbol.asyncIterator]()
  source.push({ data: 1 })
  t.alike((await it.next()).value, { data: 1 })
  source.destroy(new Error('read failed'))
  await t.exception(it.next(), /read failed/)
  const next = new Readable()
  new Snapshots().follow(next).destroy()
  t.ok(next.destroying)
})

test('changes follow insertions and deletions even when the caller edits its lists', (t) => {
  const stream = new Snapshots({ changes: true })
  t.teardown(() => stream.destroy())
  const [a, b, c] = ['a', 'b', 'c'].map((id) => ({ id }))
  const first = stream.show({ data: [a, c] })
  const inserted = stream.show({ data: [a, b, c] })
  t.alike(inserted.changes, [{ prev: null, next: b }])
  inserted.data.reverse()
  const removed = stream.show({ data: [a, b] })
  t.alike(removed.changes, [{ prev: c, next: null }])
  const edited = { ...b, text: 'edited' }
  t.alike(stream.show({ data: [a, edited] }).changes, [{ prev: b, next: edited }])
  t.alike(first.data, [a, c])
  t.alike(removed.data, [a, b])
  t.alike(inserted.data, [c, b, a])
})

test('an unchanged page skips repeats and still reports a changed total', (t) => {
  const stream = new Snapshots({ changes: true })
  t.teardown(() => stream.destroy())
  const row = { id: 'a' }
  t.ok(stream.show({ data: [row], total: 1 }).reset)
  t.is(stream.show({ data: [row], total: 1 }), null)
  t.alike(stream.show({ data: [row], total: 2 }), {
    data: [row],
    total: 2,
    reset: false,
    changes: []
  })
})

test('replaying changes recovers every row across edits, moves and deletions', (t) => {
  const stream = new Snapshots({ changes: true })
  t.teardown(() => stream.destroy())
  let seed = 412
  const pick = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed >>> 12) % n
  }
  const rows = []
  const replay = new Map()
  for (let i = 0; i < 10000; i++) {
    const at = pick(rows.length || 1)
    const op = pick(6)
    if (!rows.length || op === 0) rows.splice(at, 0, { id: String(i), bytes: b4a.alloc(4, i) })
    else if (op === 1) rows.splice(at, 1)
    else if (op === 2) rows.reverse()
    else if (op === 3) rows.splice(pick(rows.length), 0, ...rows.splice(at, 1))
    else if (op === 4) rows[at] = { ...rows[at] }
    else rows[at] = { ...rows[at], bytes: b4a.alloc(4, i) }

    const item = stream.show({ data: rows.slice() })
    if (item) item.data.length = 0
    for (const { prev, next } of item?.changes ?? []) {
      const id = (next ?? prev).id
      if (prev ? replay.get(id) !== JSON.stringify(prev) : replay.has(id)) {
        return t.fail('bad previous row at ' + i)
      }
      if (next) replay.set(id, JSON.stringify(next))
      else replay.delete(id)
    }
    if (
      replay.size !== rows.length ||
      rows.some((row) => replay.get(row.id) !== JSON.stringify(row))
    ) {
      return t.fail('replay differs at ' + i)
    }
  }
  t.pass('all 10,000 snapshots agree')
})

test('changes: reused rows need no id lookup or serialization, even between two edits', (t) => {
  const stream = new Snapshots({ changes: true })
  t.teardown(() => stream.destroy())
  let reads = 0
  const unchanged = (id) => ({
    get id() {
      reads++
      return id
    },
    toJSON() {
      reads++
      return { id }
    }
  })
  const first = unchanged('a')
  const middle = unchanged('c')
  const last = unchanged('e')
  const before = { id: 'b', text: 'before' }
  const after = { id: 'b', text: 'after' }
  const gone = { id: 'd' }
  const added = { id: 'f' }
  const initial = stream.show({ data: [first, before, middle, gone, last] })
  t.is(initial.changes.length, 5)
  initial.data.length = 0
  reads = 0
  const { changes } = stream.show({ data: [first, after, middle, added, last] })
  t.alike(changes, [
    { prev: before, next: after },
    { prev: null, next: added },
    { prev: gone, next: null }
  ])
  t.is(reads, 0)
  t.alike(stream.show({ data: [first, added, middle, { ...after }, last] }).changes, [])
})
