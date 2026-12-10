/** @type {WeakMap<object[], object[]>} */
const sources = new WeakMap()

/**
 * Remember the rows a list was resolved from. A store hands rows that did not change as the same objects from
 * one snapshot to the next; resolving may copy them, so what changed is told from the rows before resolving.
 *
 * @template T
 * @param {T[]} resolved
 * @param {object[]} source
 * @returns {T[]}
 */
export function resolvedFrom(resolved, source) {
  sources.set(resolved, source)
  return resolved
}

/**
 * @param {object[]} rows  A list a read or a watch gave.
 * @returns {object[]}  The rows it was resolved from, or the list itself when it was not resolved.
 */
export function sourceOf(rows) {
  return sources.get(rows) ?? rows
}

/**
 * The part of a list that changed between two snapshots of it: the rows between what both start and end with.
 * Rows that did not change are the same objects in both, so the ends are found without reading a row.
 *
 * @template T
 * @param {T[]} held  The list as it was.
 * @param {T[]} rows  The list as it is.
 * @returns {{ start: number, drop: number, rows: T[] }}  `drop` rows of `held` go at `start`, `rows` take their place.
 */
export function changedPart(held, rows) {
  const most = Math.min(held.length, rows.length)
  let start = 0
  while (start < most && held[start] === rows[start]) start++
  let same = 0
  while (same < most - start && held[held.length - 1 - same] === rows[rows.length - 1 - same]) {
    same++
  }
  return {
    start,
    drop: held.length - same - start,
    rows: rows.slice(start, rows.length - same)
  }
}
