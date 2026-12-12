function withChanges(stream) {
  let last = null
  return (item) => {
    const rows = [item.data].flat().filter((row) => row != null)
    stream.push({ ...item, changes: changed(last ?? [], rows), reset: last === null })
    last = rows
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

export { withChanges, changedPart, touched }
