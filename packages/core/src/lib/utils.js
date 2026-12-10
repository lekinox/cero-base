import b4a from 'b4a'
import { Readable } from 'streamx'

import { ROLE_PERMS, RANK, QUERY_RESERVED, WRITE, INVITE, ASSIGN, REMOVE } from './constants.js'
import { CeroError } from './errors.js'

// can() callers need the capability names, and constants.js is not public
export { WRITE, INVITE, ASSIGN, REMOVE } from './constants.js'

const PERMS = new Set([WRITE, INVITE, ASSIGN, REMOVE])

// binding the db key makes an admission unreplayable across databases
const ADD_WRITER_TAG = b4a.from('cero/add-writer')
const JOIN_TAG = b4a.from('cero/join')

// fields the write path stamps itself, always allowed
const SYSTEM_FIELDS = new Set(['id', 'memberId', 'index', 'createdAt', 'updatedAt'])

/** @type {(dbKey: Uint8Array, writer: Uint8Array, appender: Uint8Array) => Uint8Array} */
export function admission(dbKey, writer, appender) {
  return b4a.concat([ADD_WRITER_TAG, dbKey, writer, appender])
}

// what a joiner's identity signs: this database, this invite, this writer, where the keys go
/** @type {(dbKey: Uint8Array, invite: Uint8Array, writer: Uint8Array, reply: Uint8Array) => Uint8Array} */
export function joining(dbKey, invite, writer, reply) {
  return b4a.concat([JOIN_TAG, dbKey, invite, writer, reply])
}

/**
 * Whether `role` is granted `perm` under the default policy.
 *
 * @param {string} role
 * @param {string} perm
 * @returns {boolean}
 */
export function can(role, perm) {
  if (!PERMS.has(perm)) {
    throw CeroError.INVALID(`'${perm}' is not a permission: write, invite, assign or remove`)
  }
  // an own key only: a role named after an object's own keys (constructor, __proto__) is none
  const perms = Object.hasOwn(ROLE_PERMS, role) ? ROLE_PERMS[role] : null
  return !!perms && (perms.includes('*') || perms.includes(perm))
}

// an unknown role grants nothing; callers taking a role from an app must check it
/** @type {(role: string) => boolean} */
export function isRank(role) {
  return typeof role === 'string' && Object.hasOwn(RANK, role)
}

/** @type {(a: string, b: string) => boolean} */
export function grants(a, b) {
  return isRank(a) && isRank(b) && RANK[a] >= RANK[b]
}
/** @type {(a: string, b: string) => boolean} */
export function outranks(a, b) {
  return isRank(a) && isRank(b) && RANK[a] > RANK[b]
}

/** @type {(value: unknown) => boolean} */
export function isOptions(value) {
  if (typeof value !== 'object' || value === null) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Stream-of-snapshots primitive. Couples a `get` (returns the latest value) with a `watch`
 * (re-fires on change) and emits the newest snapshot every time `watch` ticks.
 *
 * @template T
 * @param {object} args
 * @param {() => Promise<T> | T} args.get
 * @param {(fn: () => void) => (() => void) | void} args.watch
 * @returns {import('streamx').Readable<T>}
 */
export function subscribe({ get, watch }) {
  let stop = null
  let last
  const stream = new Readable({
    destroy(cb) {
      Promise.resolve(stop?.()).then(() => cb(null), cb)
    }
  })

  const emit = (data) => {
    const snap = JSON.stringify(data)
    if (snap === last) return
    last = snap
    stream.push(data)
  }

  // one get() in flight; ticks mid-read fold into a single trailing re-read
  let running = false
  let dirty = false
  const push = async () => {
    if (stream.destroyed) return
    if (running) {
      dirty = true
      return
    }
    running = true
    try {
      do {
        dirty = false
        const data = await get()
        if (stream.destroyed) return
        emit(data)
      } while (dirty)
    } catch (e) {
      stream.destroy(e)
    } finally {
      running = false
    }
  }

  stop = watch(push)
  push()
  return stream
}

// the only plain characters with an accent to take off are ^ and `
const ACCENTED = /[^\x20-\x5d\x5f\x61-\x7e]/

function fold(s) {
  const bare = ACCENTED.test(s) ? s.normalize('NFD').replace(/\p{Diacritic}/gu, '') : s
  return bare.toLowerCase().replace(/\s/g, '')
}

const IDS = new Set(['id', 'memberId'])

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

// a search folds one term for every row it reads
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
  // ids are random z32: any term can occur in one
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
  if (query.fields !== undefined && !Array.isArray(query.fields)) {
    throw CeroError.INVALID('fields is a list of field names')
  }
  const { gt, gte, lt, lte, reverse, limit, fields } = query
  const eq = Object.keys(query).filter((key) => !QUERY_RESERVED.has(key))
  const folded = query.search ? terms(query.search) : null
  const ranged = gt !== undefined || gte !== undefined || lt !== undefined || lte !== undefined
  if (!eq.length && !ranged && !folded && !reverse && limit === undefined) return rows

  const keeps = (row) => {
    for (const key of eq) if (!valueEq(row[key], query[key])) return false
    if (gt !== undefined && !(row.id > gt)) return false
    if (gte !== undefined && !(row.id >= gte)) return false
    if (lt !== undefined && !(row.id < lt)) return false
    if (lte !== undefined && !(row.id <= lte)) return false
    return !folded || hits(row, folded, fields)
  }

  // one pass that stops at the limit, from the end when reversed
  const max = Number.isInteger(limit) && limit >= 0 ? limit : Infinity
  const out = []
  const step = reverse ? -1 : 1
  for (
    let i = reverse ? rows.length - 1 : 0;
    i >= 0 && i < rows.length && out.length < max;
    i += step
  ) {
    if (keeps(rows[i])) out.push(rows[i])
  }
  return max === Infinity && limit !== undefined ? out.slice(0, limit) : out
}

function valueEq(a, b) {
  if (a instanceof Uint8Array && b instanceof Uint8Array) return b4a.equals(a, b)
  return a === b
}

/**
 * Run `fn` once `prev` has ended, however it ended: one after the other. `fn` is awaited as it starts, so when
 * it fails at once, as a write on a database that closed while it waited, the promise that rejects is the one the
 * caller already holds. Returned from a `then`, it would be rejected for a turn with nobody holding it, and Bare
 * reports that as uncaught when a stream is destroyed in that turn.
 *
 * @template T
 * @param {Promise<unknown> | null | undefined} prev
 * @param {() => Promise<T> | T} fn
 * @returns {Promise<T>}
 */
export async function inTurn(prev, fn) {
  await prev?.catch(() => {})
  return await fn()
}

/**
 * Run `cb` when `signal` aborts — or immediately if it already has.
 *
 * @param {AbortSignal | undefined} signal
 * @param {() => void} cb
 * @returns {(() => void) | undefined}
 */
export function onAbort(signal, cb) {
  if (!signal) return
  if (signal.aborted) return void cb()
  signal.addEventListener('abort', cb, { once: true })
  return () => signal.removeEventListener('abort', cb)
}

/** @type {<T>(row: T, createdAt?: number | null, ts?: number) => T & { createdAt: number, updatedAt: number }} */
export function stamp(row, createdAt, ts = Date.now()) {
  return { ...row, createdAt: createdAt ?? ts, updatedAt: ts }
}

/**
 * Refuse a field the ref does not declare: the encoder would drop it and the returned row would lie.
 *
 * @param {string} name
 * @param {{ fields?: string[] } | undefined} ref
 * @param {Record<string, unknown> | null | undefined} row
 */
export function checkFields(name, ref, row) {
  const declared = ref?.fields
  if (!declared || !row) return
  for (const key of Object.keys(row)) {
    if (declared.includes(key) || SYSTEM_FIELDS.has(key)) continue
    throw CeroError.INVALID(
      `unknown field '${key}' on '${name}' — declared: ${declared.join(', ') || '(none)'}`
    )
  }
}

/**
 * Refuse a whole row that lacks a required field: the encoder would fail on it with no code.
 *
 * @param {string} name
 * @param {{ required?: Record<string, string> } | undefined} ref
 * @param {Record<string, unknown>} row
 */
export function checkRequired(name, ref, row) {
  for (const key in ref?.required) {
    if (row[key] == null && !SYSTEM_FIELDS.has(key)) {
      throw CeroError.INVALID(`'${key}' is required on '${name}'`)
    }
  }
}
