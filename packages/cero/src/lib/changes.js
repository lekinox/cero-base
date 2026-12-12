import { Readable } from 'streamx'

class Snapshots extends Readable {
  constructor({ changes = false, ...opts } = {}) {
    super(opts)
    this.show = changes ? withChanges() : (item) => item
    this.newest = null
    this.wanted = false
  }

  _read(done) {
    this.wanted = true
    this.add(this.newest)
    done(null)
  }

  add(item) {
    this.newest = item
    if (!this.wanted || !item || this.destroying) return
    this.newest = null
    this.wanted = this.push(this.show(item)) !== false
  }
}

function withChanges() {
  let last = null
  return (item) => {
    const rows = Array.isArray(item.data) ? item.data : [item.data]
    const shown = { ...item, changes: changed(last ?? [], rows), reset: last === null }
    // The caller may sort or empty its copy of the list.
    last = rows.slice()
    return shown
  }
}

function changed(before, rows) {
  const { start, drop, rows: fresh } = changedPart(before, rows)
  const was = new Map()
  for (let i = start; i < start + drop; i++) {
    const row = before[i]
    if (row != null) was.set(row.id, row)
  }
  const changes = []
  for (const next of fresh) {
    if (next == null) continue
    const prev = was.get(next.id) ?? null
    was.delete(next.id)
    if (prev === next || (prev && JSON.stringify(prev) === JSON.stringify(next))) continue
    changes.push({ prev, next })
  }
  for (const prev of was.values()) changes.push({ prev, next: null })
  return changes
}

function changedPart(held, rows) {
  const most = Math.min(held.length, rows.length)
  let start = 0
  while (start < most && held[start] === rows[start]) start++
  let same = 0
  while (same < most - start && held[held.length - 1 - same] === rows[rows.length - 1 - same]) {
    same++
  }
  return { start, drop: held.length - start - same, rows: rows.slice(start, rows.length - same) }
}

export { Snapshots, changedPart }
