import b4a from 'b4a'
import { Readable } from 'streamx'

import { bounded } from '../lib/wait.js'
import { matcher } from '../lib/query.js'
import { inTurn } from '../lib/utils.js'

/**
 * @typedef {Record<string, unknown> & { id: string, index?: number }} Row
 */

/**
 * The order a collection reads in: by `index`. Sorting is stable, so rows with one index stay as the view
 * holds them, by id.
 *
 * @param {Row} a
 * @param {Row} b
 * @returns {number}
 */
export function byIndex(a, b) {
  return (a.index ?? 0) - (b.index ?? 0)
}

function kept(row, matches) {
  return row && (!matches || matches(row)) ? row : null
}

/**
 * @param {{ diff: (col: string, opts: { from?: { key: Uint8Array, length: number } }) => AsyncIterable<{ left: Row | null, right: Row | null }> & { destroy: () => void } }} snapshot
 * @param {string} col
 * @param {{ key: Uint8Array, length: number } | null} from
 * @param {((row: Row) => boolean) | null} matches  Only pairs with a side it accepts, that side alone.
 * @param {boolean} boundRead  Bound the read, as for a point this device may never have applied.
 * @returns {Promise<Array<{ prev: Row | null, next: Row | null }> | null>}
 */
export async function diffRows(snapshot, col, from, matches, boundRead) {
  const stream = snapshot.diff(col, from ? { from } : {})
  const read = async () => {
    const changes = []
    for await (const { left, right } of stream) {
      const prev = kept(left, matches)
      const next = kept(right, matches)
      if (prev || next) changes.push({ prev, next })
    }
    return changes
  }
  if (!boundRead || !from) return read()
  const done = await bounded(read())
  if (!done) stream.destroy()
  return done ? done.value : null
}

/**
 * A stream fed by a collection as it changes. `step` runs once at the start and once after every touch, one run
 * at a time, and what it answers is pushed unless it is null. Touches during a run, or while the reader is
 * behind, fold into the next run.
 *
 * @template T
 * @param {(mark: () => void) => () => void} listen  Calls `mark` on every touch; answers how to stop.
 * @param {() => Promise<T | null>} step
 * @returns {Readable}
 */
export function follow(listen, step) {
  let dirty = true
  let wake = null
  const mark = () => {
    dirty = true
    if (wake !== null) wake()
  }
  const off = listen(mark)
  const stream = new Readable({
    read: async (cb) => {
      try {
        let found = null
        while (found === null && !stream.destroying) {
          if (!dirty) {
            await new Promise((resolve) => {
              wake = resolve
            })
          }
          dirty = false
          found = await step()
        }
        if (found !== null) stream.push(found)
        cb(null)
      } catch (err) {
        cb(err)
      }
    },
    predestroy() {
      off()
      mark()
    }
  })
  return stream
}

/**
 * The rows of a collection a query keeps, in order, held as the view moves: the first read takes every row, each
 * one after takes only the rows that changed since, so a read costs what changed and not what the collection
 * holds. A view that was replaced is read whole again. Reads run one at a time, so many readers share one list.
 *
 * @param {string} col
 * @param {Record<string, unknown> | null} where  The query's conditions, without `reverse` and `limit`.
 * @returns {(view: object) => Promise<{ rows: Row[], version: number }>}  The rows, owned by the list: copy
 *   them in the same turn, before handing them on. `version` rises when what the query keeps has changed.
 */
export function liveList(col, where) {
  let matches = null
  let rows = null
  let at = null
  let version = 0
  let reading = null
  const read = async (view) => {
    const head = view.engine.head()
    const known = rows !== null && at !== null && at.view === view && head !== null
    if (!known || !b4a.equals(at.head.key, head.key)) {
      matches = matcher(where)
      const all = await view.find(col, {}).toArray()
      const next = matches ? all.filter(matches) : all
      if (next.length > 1) next.sort(byIndex)
      if (rows === null || JSON.stringify(rows) !== JSON.stringify(next)) version++
      rows = next
      at = head && { head, view }
      return
    }
    if (at.head.length === head.length) return
    const changes = await changedSince(view, col, at.head, head)
    at = { head, view }
    let changed = false
    for (const { prev: left, next: right } of changes) {
      const prev = kept(left, matches)
      const next = kept(right, matches)
      if (!prev && !next) continue
      if (prev && (!next || inOrder(prev, next) !== 0)) take(rows, prev)
      if (next) place(rows, next)
      changed = true
    }
    if (changed) version++
  }
  return async (view) => {
    await (reading = inTurn(reading, () => read(view)))
    return { rows, version }
  }
}

/**
 * A copy of a row for a caller to keep and change: the row a list holds stays as the view gave it. Bytes are
 * not copied, as a read from the view hands them.
 *
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function owned(value) {
  if (Array.isArray(value)) return value.map(owned)
  if (value === null || typeof value !== 'object') return value
  if (Object.getPrototypeOf(value) !== Object.prototype) return value
  const copy = { ...value }
  for (const key in copy) {
    const inner = copy[key]
    if (inner !== null && typeof inner === 'object') copy[key] = owned(inner)
  }
  return copy
}

/** @type {WeakMap<object, Map<string, { from: number, to: number, key: Uint8Array, changes: Promise<Array<{ prev: Row | null, next: Row | null }>> }>>} */
const read = new WeakMap()

/**
 * The rows of a collection that differ between two points of a view, read once for every list that asks for the
 * same two points: ten lists over one collection cost one read.
 *
 * @param {object} view
 * @param {string} col
 * @param {{ key: Uint8Array, length: number }} from
 * @param {{ key: Uint8Array, length: number }} head  Where the view stands now.
 * @returns {Promise<Array<{ prev: Row | null, next: Row | null }>>}
 */
function changedSince(view, col, from, head) {
  let byCollection = read.get(view)
  if (!byCollection) {
    byCollection = new Map()
    read.set(view, byCollection)
  }
  const kept = byCollection.get(col)
  if (
    kept &&
    kept.from === from.length &&
    kept.to === head.length &&
    b4a.equals(kept.key, head.key)
  ) {
    return kept.changes
  }
  const snapshot = view.snapshot()
  const changes = diffRows(snapshot, col, from, null, false).finally(() =>
    snapshot.close().catch(() => {})
  )
  const entry = { from: from.length, to: head.length, key: head.key, changes }
  byCollection.set(col, entry)
  changes.catch(() => {
    if (byCollection.get(col) === entry) byCollection.delete(col)
  })
  return changes
}

/**
 * Where a row sits among rows in reading order: the first place whose row does not come before it.
 *
 * @param {Row[]} rows
 * @param {Row} row
 * @returns {number}
 */
function slot(rows, row) {
  let low = 0
  let high = rows.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (inOrder(rows[middle], row) < 0) low = middle + 1
    else high = middle
  }
  return low
}

/**
 * @param {Row} a
 * @param {Row} b
 * @returns {number}  The order of two rows as a read gives them: by index, then by id as the view sorts ids.
 */
function inOrder(a, b) {
  const byOrder = byIndex(a, b)
  if (byOrder !== 0 || a.id === b.id) return byOrder
  return b4a.compare(b4a.from(a.id), b4a.from(b.id))
}

function take(rows, row) {
  const at = slot(rows, row)
  if (rows[at]?.id === row.id) rows.splice(at, 1)
}

function place(rows, row) {
  const at = slot(rows, row)
  if (rows[at]?.id === row.id) rows[at] = row
  else rows.splice(at, 0, row)
}
