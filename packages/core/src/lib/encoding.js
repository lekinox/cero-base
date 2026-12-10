import c from 'compact-encoding'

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
    preencode(state, value) {
      for (const [name, encoding] of fields) encoding.preencode(state, value[name])
    },
    encode(state, value) {
      for (const [name, encoding] of fields) encoding.encode(state, value[name])
    },
    decode(state) {
      const value = {}
      for (const [name, encoding] of fields) value[name] = encoding.decode(state)
      return value
    }
  }
}
