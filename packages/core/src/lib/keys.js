import b4a from 'b4a'
import hid from 'hypercore-id-encoding'

const EMPTY = b4a.alloc(0)
const keyIds = new WeakMap()

/**
 * A key's z32 id, encoded once per buffer.
 *
 * @param {Uint8Array} key
 * @returns {string}
 */
export function keyId(key) {
  let id = keyIds.get(key)
  if (id === undefined) {
    id = hid.encode(key)
    keyIds.set(key, id)
  }
  return id
}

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
