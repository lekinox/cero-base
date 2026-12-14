import b4a from 'b4a'
import sodium from 'sodium-universal'

/**
 * Keep protected keys in protected memory and ordinary secrets out of the shared buffer pool.
 * @template {Uint8Array | null | undefined} T
 * @param {T} bytes
 * @returns {T}
 */
export function copyKey(bytes) {
  if (!bytes) return bytes
  const value = bytes.secure
    ? sodium.sodium_malloc(bytes.byteLength)
    : b4a.allocUnsafeSlow(bytes.byteLength)
  value.set(bytes)
  return value
}

/**
 * @template {{ publicKey: Uint8Array, secretKey: Uint8Array }} T
 * @param {T} pair
 * @returns {T}
 */
export function copyPair(pair) {
  return { ...pair, publicKey: copyKey(pair.publicKey), secretKey: copyKey(pair.secretKey) }
}
