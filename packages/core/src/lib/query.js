import b4a from 'b4a'
import { QUERY_RESERVED } from './constants.js'
import { CeroError } from './errors.js'

const ACCENTED = /[^\x20-\x5d\x5f\x61-\x7e]/

function fold(s) {
  const bare = ACCENTED.test(s) ? s.normalize('NFD').replace(/\p{Diacritic}/gu, '') : s
  return bare.toLowerCase().replace(/\s/g, '')
}

const IDS = new Set(['id', 'memberId'])
const BOUNDS = ['gt', 'gte', 'lt', 'lte']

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

let folding = ''
let folded = []

function terms(term) {
  const text = String(term)
  if (text !== folding) {
    folded = text.split(/\s+/).map(fold).filter(Boolean)
    folding = text
  }
  return folded
}

/** @param {Record<string, unknown>} row @param {string[]} folded @param {string[]} [fields] */
function hits(row, folded, fields) {
  const keys = fields && fields.length ? fields : Object.keys(row).filter((k) => !IDS.has(k))
  if (folded.length === 1) {
    for (const key of keys) {
      if (typeof row[key] === 'string' && fold(row[key]).includes(folded[0])) return true
    }
    return false
  }
  const hay = keys.map((k) => (typeof row[k] === 'string' ? fold(row[k]) : '')).join(' ')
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
  const eq = equalFields(query)
  const folded = query.search ? terms(query.search) : null
  if (!eq.length && !folded && !hasBounds(query)) return null

  return (row) => {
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
export function splitQuery({ reverse, limit, ...where }) {
  const filtered = Object.values(where).some((value) => value !== undefined)
  return { reverse, limit, where: filtered ? where : null }
}

/**
 * @param {import('hyperdb')} view
 * @param {{ path: string, range: Record<string, unknown>, rest: Record<string, unknown>, countFrom?: string, sort?: (a: object, b: object) => number }} plan
 */
export async function readList(view, { path, range, rest, countFrom = path, sort }) {
  const { reverse, limit, where } = splitQuery(rest)
  const rows = await view.find(path, range).toArray()
  const matched = filter(rows, where)
  if (sort && matched.length > 1) matched.sort(sort)
  if (reverse) matched.reverse()
  const data = limit === undefined ? matched : matched.slice(0, limit)
  let total = matched.length
  if (range.limit !== undefined && total >= range.limit) {
    const { limit, reverse, ...bounds } = range
    total = where?.total ? (await view.find(countFrom, bounds).toArray()).length : null
  }
  return { data: data.map(owned), total, size: data.length }
}

/**
 * Bytes may point into cached storage blocks, even in a newly decoded row.
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function owned(value) {
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Uint8Array) return b4a.from(value)
  if (Array.isArray(value)) return value.map(owned)
  if (Object.getPrototypeOf(value) !== Object.prototype) return value
  const copy = { ...value }
  for (const key in copy) {
    if (typeof copy[key] === 'object') copy[key] = owned(copy[key])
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
  const row = owned(await view.get(col, { id: single ? query : query.id }))
  if (single) return { data: row ?? null }
  const keeps = matcher(query)
  const matched = row && keeps(row) ? [row] : []
  const data = matched.slice(0, limit)
  return { data, total: matched.length, size: data.length }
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
  const step = reverse ? -1 : 1
  for (
    let i = reverse ? rows.length - 1 : 0;
    i >= 0 && i < rows.length && out.length < max;
    i += step
  ) {
    if (!keeps || keeps(rows[i])) out.push(rows[i])
  }
  return max === Infinity && limit !== undefined ? out.slice(0, limit) : out
}

function valueEq(a, b) {
  if (a instanceof Uint8Array && b instanceof Uint8Array) return b4a.equals(a, b)
  return a === b
}
