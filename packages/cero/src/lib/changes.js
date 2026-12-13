import { Readable } from 'streamx'
import { subscribe } from '@cero-base/core/utils'

// Local views share the same subscription lifetime and supply their own get().
export class Live {
  _told = new Set()

  watch(name, query) {
    const watch = (fn) => {
      this._told.add(fn)
      return () => this._told.delete(fn)
    }
    return subscribe({ get: () => this.get(name, query), watch })
  }

  _changed() {
    for (const fn of this._told) fn()
  }
}

class Snapshots extends Readable {
  constructor({ changes = false } = {}) {
    super()
    this.show = changes ? withChanges() : (item) => item
    this._source = null
    this._newest = null
    this._wanted = false
  }

  follow(source, map = (item) => item, ignore = null) {
    this._source = source
    source.on('data', (item) => this.add(map(item)))
    source.on('error', (err) => this.destroy(ignore && err.code === ignore ? null : err))
    source.on('close', () => this.destroy())
    return this
  }

  _predestroy() {
    this._source?.destroy()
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
    const next = this.show(item)
    if (next) this._wanted = this.push(next) !== false
  }
}

function withChanges() {
  let last = null
  let total
  return (item) => {
    const data = Array.isArray(item.data) ? item.data : [item.data]
    const before = last ?? []
    const { start, drop, rows } = changedPart(before, data)
    const was = new Map()
    for (let i = 0; i < drop; i++) {
      const row = before[start + i]
      if (row != null && row !== rows[i]) was.set(row.id, row)
    }

    const changes = []
    for (let i = 0; i < rows.length; i++) {
      const next = rows[i]
      if (next == null || (i < drop && next === before[start + i])) continue
      const prev = was.get(next.id) ?? null
      was.delete(next.id)
      if (prev === next || (prev && JSON.stringify(prev) === JSON.stringify(next))) continue
      changes.push({ prev, next })
    }
    for (const prev of was.values()) changes.push({ prev, next: null })
    const reset = last === null
    last = replace(before, start, drop, rows)
    if (!reset && !changes.length && total === item.total && !drop && !rows.length) return null
    total = item.total
    return { ...item, changes, reset }
  }
}

function changedPart(held, rows) {
  const most = Math.min(held.length, rows.length)
  let start = 0
  while (start < most && held[start] === rows[start]) start++
  const prev = held.length - 1
  const next = rows.length - 1
  let same = 0
  while (same < most - start && held[prev - same] === rows[next - same]) same++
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
