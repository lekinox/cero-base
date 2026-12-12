import test from 'brittle'
import { Snapshots } from '../../src/lib/changes.js'

test('changes follow insertions and deletions even when the caller edits its lists', (t) => {
  const stream = new Snapshots({ changes: true })
  t.teardown(() => stream.destroy())
  const [a, b, c] = ['a', 'b', 'c'].map((id) => ({ id }))
  const first = stream._show({ data: [a, c] })
  const inserted = stream._show({ data: [a, b, c] })
  t.alike(inserted.changes, [{ prev: null, next: b }])
  inserted.data.reverse()
  const removed = stream._show({ data: [a, b] })
  t.alike(removed.changes, [{ prev: c, next: null }])
  const edited = { ...b, text: 'edited' }
  t.alike(stream._show({ data: [a, edited] }).changes, [{ prev: b, next: edited }])
  t.alike(first.data, [a, c])
  t.alike(removed.data, [a, b])
  t.alike(inserted.data, [c, b, a])
})

test('changes: reused rows need no serialization, even between two edits', (t) => {
  const stream = new Snapshots({ changes: true })
  t.teardown(() => stream.destroy())
  let reads = 0
  const unchanged = (id) => ({
    id,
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
  const initial = stream._show({ data: [first, before, middle, gone, last] })
  t.is(initial.changes.length, 5)
  initial.data.length = 0
  const { changes } = stream._show({ data: [first, after, middle, added, last] })
  t.alike(changes, [
    { prev: before, next: after },
    { prev: null, next: added },
    { prev: gone, next: null }
  ])
  t.is(reads, 0)
  t.alike(stream._show({ data: [first, added, middle, { ...after }, last] }).changes, [])
})
