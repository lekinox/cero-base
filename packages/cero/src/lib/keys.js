/**
 * Device lists and saved topic writers both pack 32-byte public keys back to back.
 *
 * @param {Uint8Array | null} [bytes]
 * @returns {Uint8Array[]}
 */
export function keysIn(bytes) {
  const length = Math.floor((bytes?.byteLength ?? 0) / 32)
  return Array.from({ length }, (_, i) => bytes.subarray(i * 32, (i + 1) * 32))
}
