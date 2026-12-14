import b4a from 'b4a'
import hid from 'hypercore-id-encoding'

import { CeroError } from './errors.js'

const EMPTY = b4a.alloc(0)

/**
 * A caller can refill the same public key buffer for a different peer.
 * @template T
 * @param {(key: Uint8Array) => T} derive
 * @returns {(key: Uint8Array) => T}
 */
export function byKey(derive) {
  const cache = new WeakMap()
  return (key) => {
    const hit = cache.get(key)
    if (hit && b4a.equals(hit.key, key)) return hit.value
    const value = derive(key)
    if (key?.byteLength === 32) cache.set(key, { key: b4a.from(key), value })
    return value
  }
}

/** @type {(key: Uint8Array) => string} */
export const keyId = byKey(hid.encode)

/** @type {(key: string | Uint8Array) => Uint8Array} */
export function toKey(key) {
  return typeof key === 'string' ? hid.decode(key) : key
}

/** @type {(bytes?: Uint8Array | null) => Uint8Array[]} */
export function keysOf(bytes) {
  // A truncated list cannot vouch for a writer.
  if (!bytes?.byteLength || bytes.byteLength % 32) return []
  const keys = new Array(bytes.byteLength / 32)
  for (let i = 0; i < keys.length; i++) keys[i] = bytes.subarray(i * 32, (i + 1) * 32)
  return keys
}

/** @type {(keys: Uint8Array[], key: Uint8Array) => boolean} */
export function hasKey(keys, key) {
  return keys.some((other) => b4a.equals(other, key))
}

/** @type {(a?: Uint8Array | null, b?: Uint8Array | null) => boolean} */
export function sameBytes(a, b) {
  return b4a.equals(a ?? EMPTY, b ?? EMPTY)
}

/**
 * @param {unknown} stamp
 * @returns {boolean} Whether it is a nonzero 32-bit epoch stamp.
 */
export function isStamp(stamp) {
  return Number.isInteger(stamp) && stamp > 0 && stamp <= 0xffffffff
}

export function checkEpoch(stamp, entropy) {
  if (!isStamp(stamp)) {
    throw CeroError.INVALID(`epoch stamp: ${stamp}`)
  }
  if (!b4a.isBuffer(entropy) || entropy.byteLength !== 32) {
    throw CeroError.INVALID('epoch entropy must be 32 bytes')
  }
}
