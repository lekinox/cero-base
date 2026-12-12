import test from 'brittle'
import { Snapshots } from '../../src/lib/changes.js'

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
  const initial = stream.show({ data: [first, before, middle, gone, last] })
  t.is(initial.changes.length, 5)
  initial.data.length = 0
  const { changes } = stream.show({ data: [first, after, middle, added, last] })
  t.alike(changes, [
    { prev: before, next: after },
    { prev: null, next: added },
    { prev: gone, next: null }
  ])
  t.is(reads, 0)
  t.alike(stream.show({ data: [first, added, middle, { ...after }, last] }).changes, [])
})
