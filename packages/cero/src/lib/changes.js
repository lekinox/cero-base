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
    const rows = [item.data].flat().filter((row) => row != null)
    const shown = { ...item, changes: changed(last ?? [], rows), reset: last === null }
    last = rows
    return shown
  }
}

function changed(before, rows) {
  const was = new Map(before.map((row) => [row.id, row]))
  const changes = []
  for (const next of rows) {
    const prev = was.get(next.id) ?? null
    was.delete(next.id)
    if (JSON.stringify(prev) !== JSON.stringify(next)) changes.push({ prev, next })
  }
  for (const prev of was.values()) changes.push({ prev, next: null })
  return changes
}

function changedPart(held, rows) {
  const most = Math.min(held.length, rows.length)
  let start = 0
  while (start < most && held[start] === rows[start]) start++
  let same = 0
  while (same < most - start && held.at(-1 - same) === rows.at(-1 - same)) same++
  return { start, drop: held.length - same - start, rows: rows.slice(start, rows.length - same) }
}

function touched(database, name, fn) {
  const on = (tables) => (tables.has('*') || tables.has(name)) && fn()
  database.on('update', on)
  return () => database.off('update', on)
}

export { Snapshots, changedPart, touched }
