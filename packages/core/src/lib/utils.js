import b4a from 'b4a'
import { Readable } from 'streamx'

import { ROLE_PERMS, RANK, WRITE, INVITE, ASSIGN, REMOVE } from './constants.js'
import { CeroError } from './errors.js'

export { filter, searchHit } from './query.js'
export { WRITE, INVITE, ASSIGN, REMOVE } from './constants.js'

const PERMS = new Set([WRITE, INVITE, ASSIGN, REMOVE])

const ADD_WRITER_TAG = b4a.from('cero/add-writer')
const JOIN_TAG = b4a.from('cero/join')

const SYSTEM_FIELDS = new Set(['id', 'memberId', 'index', 'createdAt', 'updatedAt'])

/** @type {(dbKey: Uint8Array, writer: Uint8Array, appender: Uint8Array) => Uint8Array} */
export function admission(dbKey, writer, appender) {
  return b4a.concat([ADD_WRITER_TAG, dbKey, writer, appender])
}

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
  const perms = Object.hasOwn(ROLE_PERMS, role) ? ROLE_PERMS[role] : null
  return !!perms && (perms.includes('*') || perms.includes(perm))
}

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
