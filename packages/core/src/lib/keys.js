import hid from 'hypercore-id-encoding'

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
