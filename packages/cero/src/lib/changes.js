import { Readable } from 'streamx'

class Snapshots extends Readable {
  constructor({ changes = false, ...opts } = {}) {
    super(opts)
    this._show = changes ? withChanges() : (item) => item
    this._newest = null
    this._wanted = false
  }

  _read(done) {
    this._wanted = true
    this.add(this._newest)
    done(null)
  }

  add(item) {
    this._newest = item
    if (!this._wanted || !item || this.destroying) return
    this._newest = null
    this._wanted = this.push(this._show(item)) !== false
  }
}

function withChanges() {
  let last = null
  return (item) => {
    const rows = Array.isArray(item.data) ? item.data : [item.data]
    const held = last ?? []
    const part = changedPart(held, rows)
    const shown = { ...item, changes: changed(held, part), reset: last === null }
    last = replace(held, part.start, part.drop, part.rows)
    return shown
  }
}

function changed(before, { start, drop, rows }) {
  const was = new Map()
  for (let i = start; i < start + drop; i++) {
    const row = before[i]
    if (row != null) was.set(row.id, row)
  }
  const changes = []
  for (const next of rows) {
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

// Both arrays are private. The caller may reorder or empty a published snapshot.
function replace(held, start, drop, rows) {
  if (drop === held.length) return rows
  if (start + drop === held.length) held.length = start
  else if (drop !== rows.length) return held.slice(0, start).concat(rows, held.slice(start + drop))
  for (let i = 0; i < rows.length; i++) held[start + i] = rows[i]
  return held
}

export { Snapshots, changedPart, replace }
