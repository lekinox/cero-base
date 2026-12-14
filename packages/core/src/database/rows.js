import b4a from 'b4a'

import { COLLECTION, SINGLE } from '../lib/constants.js'
import { bounded, follow } from '../lib/wait.js'
import * as queries from '../lib/query.js'
import { inTurn, subscribe } from '../lib/utils.js'

/**
 * @typedef {Record<string, unknown> & { id: string, index?: number }} Row
 */

export function plan({ col, meta }, query) {
  const rest = { ...query }
  // One distinct status uses the same index, tie order and limit as scalar equality.
  if (Array.isArray(rest.status)) {
    const codes = [...new Set(rest.status)].sort((a, b) => a - b)
    if (!codes.length) return { path: col, range: {}, rest }
    rest.status = codes.length === 1 ? codes[0] : codes
  }
  const fields = queries.equalFields(rest)
  const filtered = fields.length > 0 || !!rest.search
  const index = fields.length && matchIndex(meta.indexes, fields)
  if (index) {
    const path = col + '-' + index
    const key = Object.fromEntries(fields.map((field) => [field, rest[field]]))
    const bounds = { gte: key, lte: key }
    if (Array.isArray(rest.status)) return { path, range: bounds, rest, sort: inOrder }
    if (!rest.search && !queries.hasBounds(rest)) return queries.windowed(path, bounds, rest)
    return { path, range: bounds, rest }
  }
  if (meta.orderIndex && Number.isSafeInteger(rest.index) && rest.index >= 0) {
    const key = { index: rest.index }
    return { path: col + '-index', range: { gte: key, lte: key }, rest }
  }
  const range = queries.idRange(rest, filtered)
  if (!filtered && queries.hasBounds(range)) return queries.windowed(col, range, rest)
  if (!filtered && meta.orderIndex) {
    if (rest.limit !== undefined) return queries.windowed(col + '-index', range, rest, col)
    rest.reverse = rest.reverse === true
  }
  return { path: col, range, rest, sort: queries.byIndex }
}

function matchIndex(indexes, equalKeys) {
  for (const [name, fields] of Object.entries(indexes || {})) {
    const ordered = fields.at(-1) === 'index' && !equalKeys.includes('index')
    const indexKeys = ordered ? fields.slice(0, -1) : fields
    if (indexKeys.length === equalKeys.length && indexKeys.every((f) => equalKeys.includes(f))) {
      return name
    }
  }
  return null
}

// A get can also take an indexed page from a whole collection already watched.
function scanOf({ path, sort, range, rest, countFrom }, reading = false) {
  const ordered = reading && countFrom
  if (!ordered && (!sort || queries.hasBounds(range))) return null
  const page = queries.split(ordered ? { ...rest, ...range } : rest)
  return { col: countFrom ?? path, ...page, skipCount: ordered && !page.total }
}

function page(rows, { reverse, limit, skipCount }, publish) {
  const data = reverse ? queries.filter(rows, { reverse, limit }) : rows.slice(0, limit)
  const total = skipCount && data.length === limit ? null : rows.length
  return { data: publish(data), total, size: data.length }
}

/**
 * @param {object} view
 * @param {import('../lib/refs.js').Ref} ref
 * @param {string | import('./index.js').Query} [query]
 * @param {Map<string | symbol, { rows: ReturnType<typeof liveList> }>} [lists]
 * @returns {Promise<import('./index.js').SingleResult | import('./index.js').ListResult>}
 */
export async function readRows(view, ref, query, lists) {
  if (ref.kind === SINGLE) return { data: queries.clone(await view.get(ref.col, {})) }
  if (queries.byId(query)) return queries.readById(view, ref.col, query, query.limit)
  const target = plan(ref, query)
  const scan = lists?.size && scanOf(target, true)
  const exact = scan && lists.get(queries.listKey(scan))
  const kept = exact || (scan && lists.get(scan.col))
  if (!kept) return queries.readList(view, target)
  const { rows } = await kept.rows(view)
  return page(exact ? rows : queries.filter(rows, scan.where), scan, queries.clone)
}

export function watchRows(db, ref, query, lists) {
  const { name } = ref
  const scan = ref.kind === COLLECTION && !queries.byId(query) && scanOf(plan(ref, query))
  if (!scan) {
    return subscribe({ get: () => db.get(name, query), watch: (fn) => db.onUpdate(name, fn) })
  }
  const key = queries.listKey(scan)
  const kept = lists.get(key) || { rows: liveList(scan.col, scan.where), watchers: 0 }
  const publish = snapshots()
  let seen = 0
  let last = ''
  const read = async () => {
    db.guard()
    while (db._replica.rebuilding) await db._replica.rebuilding
    const { rows, version } = await kept.rows(db.view)
    if (version === seen) return null
    seen = version
    const result = page(rows, scan, publish)
    if (scan.limit === undefined) return result
    const text = JSON.stringify(result)
    if (text === last) return null
    last = text
    return result
  }
  return follow((mark) => {
    const off = db.onUpdate(name, mark)
    if (kept.watchers++ === 0) lists.set(key, kept)
    return () => {
      off()
      if (--kept.watchers === 0) lists.delete(key)
    }
  }, read)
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
    if (!head || at?.view !== view || !b4a.equals(at.head.key, head.key)) {
      matches = queries.matcher(where)
      const all = await view.find(col, {}).toArray()
      const next = matches ? all.filter(matches) : all
      next.sort(queries.byIndex)
      if (rows === null || JSON.stringify(rows) !== JSON.stringify(next)) version++
      rows = next
      at = head && { head, view }
      return
    }
    if (at.head.length === head.length) return
    const changes = await changedSince(view, col, at.head, head)
    at = { head, view }
    for (const { prev: left, next: right } of changes) {
      const prev = kept(left, matches)
      const next = kept(right, matches)
      if (!prev && !next) continue
      if (prev && (!next || inOrder(prev, next) !== 0)) take(rows, prev)
      if (next) place(rows, next)
      version++
    }
  }
  return async (view) => {
    await (reading = inTurn(reading, () => read(view)))
    return { rows, version }
  }
}

/**
 * Keep unchanged rows stable within a watch, without sharing mutable rows between readers.
 * @returns {(rows: Row[]) => Row[]}
 */
export function snapshots() {
  const copies = new WeakMap()
  const shown = []
  let previous = []
  return (rows) => {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      if (row === previous[i]) continue
      if (!copies.has(row)) copies.set(row, queries.clone(row))
      shown[i] = copies.get(row)
    }
    previous = rows
    shown.length = rows.length
    return shown.slice()
  }
}

/** @type {WeakMap<object, Map<string, { from: number, to: number, key: Uint8Array, changes: Promise<Array<{ prev: Row | null, next: Row | null }>> }>>} */
const DIFFS = new WeakMap()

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
  if (!DIFFS.has(view)) DIFFS.set(view, new Map())
  const lists = DIFFS.get(view)
  const last = lists.get(col)
  const same = last?.from === from.length && last.to === head.length
  if (same && b4a.equals(last.key, head.key)) return last.changes
  const snapshot = view.snapshot()
  const changes = diffRows(snapshot, col, from, null, false).finally(() =>
    snapshot.close().catch(() => {})
  )
  lists.set(col, { from: from.length, to: head.length, key: head.key, changes })
  changes.catch(() => {
    if (lists.get(col)?.changes === changes) lists.delete(col)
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
export function inOrder(a, b) {
  const byOrder = queries.byIndex(a, b)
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
