import b4a from 'b4a'
import { QUERY_RESERVED } from './constants.js'
import { CeroError } from './errors.js'

const ACCENTED = /[^\x20-\x5d\x5f\x61-\x7e]/

function fold(s) {
  const bare = ACCENTED.test(s) ? s.normalize('NFD').replace(/\p{Diacritic}/gu, '') : s
  return bare.toLowerCase().replace(/\s/g, '')
}

const IDS = new Set(['id', 'memberId', 'createdBy', 'updatedBy'])
const BOUNDS = ['gt', 'gte', 'lt', 'lte']
/** @type {WeakMap<object, Map<string, number>>} */
const TOTALS = new WeakMap()
// Keep only the IDs of one small search per snapshot. Rows and their buffers stay in storage.
const MAX_MATCHES = 64
const MATCHES = new WeakMap()
const MAX_RANGES = 8

/** A stable sort preserves key order for ties. @param {{ index?: number }} a @param {{ index?: number }} b */
export function byIndex(a, b) {
  return (a.index ?? 0) - (b.index ?? 0)
}

/**
 * Whether every term is a substring of a searched field.
 *
 * @param {Record<string, unknown>} row
 * @param {string} term
 * @param {string[]} [fields]
 * @returns {boolean}
 */
export function searchHit(row, term, fields) {
  return hits(row, terms(term), fields)
}

let lastSearch
function terms(term) {
  const text = String(term)
  if (lastSearch?.text !== text) {
    lastSearch = { text, words: text.split(/\s+/).map(fold).filter(Boolean) }
  }
  return lastSearch.words
}

/** @param {Record<string, unknown>} row @param {string[]} folded @param {string[]} [fields] */
function hits(row, folded, fields) {
  const keys = fields?.length ? fields : Object.keys(row).filter((k) => !IDS.has(k))
  const text = (key) => (typeof row[key] === 'string' ? fold(row[key]) : '')
  if (folded.length === 1) return keys.some((key) => text(key).includes(folded[0]))
  const hay = keys.length === 1 ? text(keys[0]) : keys.map(text).join(' ')
  return folded.every((t) => hay.includes(t))
}

/**
 * A watch reuses the predicate on its initial rows and both sides of every later change.
 *
 * @param {Record<string, unknown> | null} [query]
 * @returns {((row: Record<string, unknown>) => boolean) | null}
 */
export function matcher(query) {
  if (!query) return null
  if (query.fields !== undefined && !Array.isArray(query.fields)) {
    throw CeroError.INVALID('fields is a list of field names')
  }
  const { gt, gte, lt, lte, fields } = query
  const keys = equalFields(query)
  const folded = query.search ? terms(query.search) : null
  if (!keys.length && !folded && !hasBounds(query)) return null
  const statuses = Array.isArray(query.status) ? new Set(query.status) : null
  const eq = statuses ? keys.filter((key) => key !== 'status') : keys

  return (row) => {
    if (statuses && !statuses.has(row.status)) return false
    for (const key of eq) if (!valueEq(row[key], query[key])) return false
    if (gt !== undefined && !(row.id > gt)) return false
    if (gte !== undefined && !(row.id >= gte)) return false
    if (lt !== undefined && !(row.id < lt)) return false
    if (lte !== undefined && !(row.id <= lte)) return false
    return !folded || hits(row, folded, fields)
  }
}

export function equalFields(query) {
  return Object.keys(query).filter((key) => !QUERY_RESERVED.has(key))
}

export function hasBounds(query) {
  return BOUNDS.some((key) => query[key] !== undefined)
}

export function idRange(query, filtered) {
  const range = {}
  for (const bound of BOUNDS) {
    const id = query[bound]
    if (id === undefined) continue
    // Beyond the surrogate boundary JS string order can disagree with the byte order of keys.
    if (filtered && (typeof id !== 'string' || /[\ud800-\uffff]/.test(id))) continue
    range[bound] = { id }
  }
  return range
}

// Apply the limit in storage only when every row in the range qualifies.
export function windowed(path, range, query, countFrom = undefined) {
  const { reverse, limit, ...rest } = query
  if (reverse === true) range.reverse = true
  if (limit !== undefined) range.limit = limit
  return { path, range, rest, countFrom }
}

/** @param {Record<string, unknown>} query */
export function split({ reverse, limit, total, ...where }) {
  const filtered = Object.values(where).some((value) => value !== undefined)
  return { reverse, limit, total, where: filtered ? clone(where) : null }
}

// Only share filters whose values have an unambiguous encoding.
/** @param {{ col: string, where: Record<string, unknown> | null }} scan */
export function listKey({ col, where }) {
  if (!where) return col
  const key = [col]
  for (const name of Object.keys(where).sort()) {
    const value = where[name]
    const list =
      Array.isArray(value) &&
      ((name === 'fields' && value.every(isString)) ||
        (name === 'status' && value.every(Number.isSafeInteger)))
    const scalar =
      isString(value) || value === null || typeof value === 'boolean' || Number.isFinite(value)
    if (!list && !scalar) return Symbol()
    key.push(name, list ? [...value] : value)
  }
  return JSON.stringify(key)
}

function isString(value) {
  return typeof value === 'string'
}

// Read consecutive status codes together. Open all ranges on the same view before awaiting.
function readRows(view, path, range) {
  const read = (bounds) => view.find(path, bounds).toArray()
  const codes = range.gte?.status
  if (!Array.isArray(codes)) return read(range)
  const ranges = []
  for (const status of codes) {
    const key = { ...range.gte, status }
    const last = ranges.at(-1)
    // At the cap, extend the final range and let the row filter exclude gaps.
    if (last && (status === last.lte.status + 1 || ranges.length === MAX_RANGES)) last.lte = key
    else ranges.push({ gte: key, lte: key })
  }
  if (ranges.length === 1) return read(ranges[0])
  return Promise.all(ranges.map(read)).then((rows) => rows.flat())
}

/**
 * @param {import('hyperdb')} view
 * @param {{ path: string, range: Record<string, unknown>, rest: Record<string, unknown>, countFrom?: string, sort?: (a: object, b: object) => number }} plan
 * @returns {Promise<{ data: Record<string, unknown>[], total: number | null, size: number }>}
 */
export async function readList(view, { path, range, rest, countFrom = path, sort }) {
  // Pending transaction edits are absent from the shared snapshot.
  const count = rest.total && range.limit !== undefined
  const snapshot = !hasBounds(range) && !view.updated() ? view.engineSnapshot : null
  const saved = count ? TOTALS.get(snapshot)?.get(countFrom) : undefined
  if (count && saved === undefined) {
    const { limit, reverse, ...bounds } = range
    if (path !== countFrom) sort = byIndex
    path = countFrom
    range = bounds
    rest = { ...rest, limit, reverse }
  }
  const { reverse, limit, where } = split(rest)
  const search = snapshot && where?.search ? listKey({ col: path, where }) : null
  const recent = search && MATCHES.get(snapshot)
  if (recent && recent.search === search) {
    const keys = filter(recent.keys, { reverse, limit })
    const data = await Promise.all(keys.map((key) => view.get(path, key)))
    return { data: data.map(clone), total: recent.keys.length, size: data.length }
  }
  const empty = Array.isArray(where?.status) && !where.status.length
  const rows = empty ? [] : await readRows(view, path, range)
  const matched = filter(rows, where)
  if (sort && matched.length > 1) matched.sort(sort)
  if (typeof search === 'string' && matched.length <= MAX_MATCHES) {
    MATCHES.set(snapshot, { search, keys: matched.map(({ id }) => ({ id })) })
  }
  if (reverse) matched.reverse()
  const data = limit === undefined ? matched : matched.slice(0, limit)
  const total =
    range.limit !== undefined && matched.length >= range.limit ? (saved ?? null) : matched.length
  if (count && snapshot && saved === undefined) {
    if (!TOTALS.has(snapshot)) TOTALS.set(snapshot, new Map())
    TOTALS.get(snapshot).set(path, total)
  }
  return { data: data.map(clone), total, size: data.length }
}

/**
 * Bytes may point into cached storage blocks, even in a newly decoded row.
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function clone(value) {
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Uint8Array) return b4a.from(value)
  if (Array.isArray(value)) return value.map(clone)
  const proto = Object.getPrototypeOf(value)
  if (proto !== null && proto !== Object.prototype) return value
  const copy = { ...value }
  for (const key in copy) {
    if (typeof copy[key] === 'object') copy[key] = clone(copy[key])
  }
  return copy
}

/** @param {string | Record<string, unknown>} [query] @returns {boolean} */
export function byId(query) {
  if (typeof query === 'string') return true
  return typeof query?.id === 'string' && Object.prototype.propertyIsEnumerable.call(query, 'id')
}

/**
 * Only a string asks for a single result. An equality on id still has a total and a page.
 *
 * @param {{ get: (col: string, key: { id: string }) => Promise<Record<string, unknown> | null> }} view
 * @param {string} col
 * @param {string | Record<string, unknown>} query
 * @param {number} [limit]
 */
export async function readById(view, col, query, limit) {
  const single = typeof query === 'string'
  const keeps = single ? null : matcher(clone(query))
  const row = await view.get(col, { id: single ? query : query.id })
  if (single) return { data: clone(row ?? null) }
  const total = row && keeps(row) ? 1 : 0
  const data = total && (limit === undefined || limit >= 1) ? [clone(row)] : []
  return { data, total, size: data.length }
}

/**
 * The in-memory query grammar over rows: equality on any non-reserved field,
 * id ranges, `search`, then `reverse` and `limit`.
 *
 * @template {Record<string, unknown>} T
 * @param {T[]} rows
 * @param {Record<string, unknown>} [query]
 * @returns {T[]}
 */
export function filter(rows, query) {
  if (!query) return rows
  const { reverse, limit } = query
  const keeps = matcher(query)
  if (!reverse && limit === undefined) return keeps ? rows.filter(keeps) : rows
  const max = Number.isInteger(limit) && limit >= 0 ? limit : Infinity
  const out = []
  for (let i = 0; i < rows.length && out.length < max; i++) {
    const row = rows[reverse ? rows.length - 1 - i : i]
    if (!keeps || keeps(row)) out.push(row)
  }
  return max === Infinity && limit !== undefined ? out.slice(0, limit) : out
}

function valueEq(a, b) {
  if (a instanceof Uint8Array && b instanceof Uint8Array) return b4a.equals(a, b)
  return a === b
}
