import sodium from 'sodium-universal'
import b4a from 'b4a'
import c from 'compact-encoding'
import z32 from 'z32'
import hid from 'hypercore-id-encoding'

import { COLLECTION } from './constants.js'
import { CeroError } from './errors.js'
import { inTurn } from './utils.js'

const idBuf = b4a.allocUnsafe(16)
const curvePkCache = new WeakMap()
const hidCache = new WeakMap()

/**
 * Generate a short opaque id (z32-encoded 16 random bytes).
 *
 * @returns {string}
 */
export function genId() {
  sodium.randombytes_buf(idBuf)
  return z32.encode(idBuf)
}

/**
 * A key's z32 id, encoded once per buffer.
 *
 * @param {Uint8Array} key
 * @returns {string}
 */
export function keyId(key) {
  let id = hidCache.get(key)
  if (id === undefined) hidCache.set(key, (id = hid.encode(key)))
  return id
}

/** @type {(key: string | Uint8Array) => Uint8Array} */
export function toKey(key) {
  return typeof key === 'string' ? hid.decode(key) : key
}

/**
 * An ed25519 public key as the curve25519 key a box is sealed to, once per buffer.
 *
 * @param {Uint8Array} publicKey
 * @returns {Uint8Array | null}  Null for a key nothing can be sealed to.
 */
export function toCurvePk(publicKey) {
  let curve = curvePkCache.get(publicKey)
  if (curve !== undefined) return curve
  try {
    const out = b4a.allocUnsafe(sodium.crypto_box_PUBLICKEYBYTES)
    sodium.crypto_sign_ed25519_pk_to_curve25519(out, publicKey)
    let nz = 0
    for (let i = 0; i < 32; i++) nz |= out[i]
    curve = nz ? out : null
  } catch {
    curve = null
  }
  curvePkCache.set(publicKey, curve)
  return curve
}

// the timer goes once the race settles, or it keeps a closed process alive
/**
 * Wait for `promise`, at most `ms`.
 *
 * @param {Promise<unknown>} promise
 * @param {number} ms
 * @returns {Promise<void>}
 */
export async function capped(promise, ms) {
  let timer = null
  try {
    await Promise.race([promise, new Promise((resolve) => (timer = setTimeout(resolve, ms)))])
  } finally {
    clearTimeout(timer)
  }
}

// an unbounded read of an old checkout wedges autobee's drain; null means untrusted
/**
 * @template T
 * @param {Promise<T>} promise
 * @param {number} [ms]
 * @returns {Promise<{ v: T } | null>}
 */
export function bounded(promise, ms = 2000) {
  let timer = null
  const bound = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
    timer.unref()
  })
  return Promise.race([promise.then((v) => ({ v })), bound]).finally(() => clearTimeout(timer))
}

/**
 * Decode `buf`, or null for no buffer or one that does not decode.
 *
 * @template T
 * @param {import('compact-encoding').Encoder<T>} encoding
 * @param {Uint8Array | null | undefined} buf
 * @returns {T | null}
 */
export function tryDecode(encoding, buf) {
  try {
    return buf ? c.decode(encoding, buf) : null
  } catch {
    return null
  }
}

/**
 * An encoding of an object: the named fields in order, each with its own encoding.
 *
 * @template T
 * @param {Array<[string, import('compact-encoding').Encoder<unknown>]>} fields
 * @returns {import('compact-encoding').Encoder<T>}
 */
export function struct(fields) {
  return {
    preencode(state, m) {
      for (const [k, enc] of fields) enc.preencode(state, m[k])
    },
    encode(state, m) {
      for (const [k, enc] of fields) enc.encode(state, m[k])
    },
    decode(state) {
      const out = {}
      for (const [k, enc] of fields) out[k] = enc.decode(state)
      return out
    }
  }
}

/**
 * Run `fn` after the one queued under `id`, dropping the entry once the last one settles.
 *
 * @template T
 * @param {Map<string, Promise<unknown>>} map
 * @param {string} id
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export function keyedTurn(map, id, fn) {
  const run = inTurn(map.get(id), fn)
  map.set(id, run)
  const done = () => map.get(id) === run && map.delete(id)
  run.then(done, done)
  return run
}

/**
 * Resolve the first value `check` gives that is not undefined, checked now and on every event.
 *
 * @template T
 * @param {import('events').EventEmitter} emitter
 * @param {string[]} events
 * @param {() => T | undefined | Promise<T | undefined>} check
 * @param {{ timeout?: number, label?: string, onClose?: () => Error, onTimeout?: () => T, coalesce?: boolean }} [opts]  `coalesce`: events during a check run it once more, not once each.
 * @returns {Promise<T>}  Rejects when the emitter closes or `timeout` ms pass, unless `onClose` or `onTimeout` says otherwise.
 */
export function awaitEvent(
  emitter,
  events,
  check,
  { timeout = 0, label = 'wait', onClose, onTimeout, coalesce = false } = {}
) {
  return new Promise((resolve, reject) => {
    let settled = false
    let busy = false
    let again = false
    const done = (err, val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      for (const ev of events) emitter.off(ev, run)
      emitter.off('close', close)
      if (err) reject(err)
      else resolve(val)
    }
    const run = async () => {
      if (settled) return
      if (coalesce && busy) return void (again = true)
      busy = true
      try {
        do {
          again = false
          const val = await check()
          if (val !== undefined) return done(null, val)
        } while (coalesce && again && !settled)
      } catch (err) {
        done(err)
      } finally {
        busy = false
      }
    }
    const close = () => done(onClose ? onClose() : CeroError.CLOSED('Database'))
    const timer =
      timeout > 0
        ? setTimeout(
            () => (onTimeout ? done(null, onTimeout()) : done(CeroError.TIMEOUT(label))),
            timeout
          )
        : null
    for (const ev of events) emitter.on(ev, run)
    emitter.once('close', close)
    run()
  })
}

/**
 * @typedef {{ name: string, kind: string, verb: string, col: string, meta: { kind?: string, verb?: string } }} Ref
 */

/**
 * @param {string} ns
 * @param {Record<string, { kind?: string, verb?: string }>} refs
 * @returns {Map<string, Ref>}
 */
export function buildRefs(ns, refs) {
  const map = new Map()
  for (const [name, meta] of Object.entries(refs)) {
    map.set(name, {
      name,
      kind: meta.kind || COLLECTION,
      verb: meta.verb || name,
      col: `@${ns}/${name}`,
      meta
    })
  }
  return map
}

/**
 * @param {Map<string, Ref>} map
 * @param {string} name
 * @returns {Ref}
 */
export function resolveRef(map, name) {
  if (typeof name !== 'string' || !name) throw CeroError.INVALID('name must be a non-empty string')
  const ref = map.get(name)
  if (!ref) throw CeroError.UNKNOWN('ref', name)
  return ref
}
