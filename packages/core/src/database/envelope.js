import b4a from 'b4a'
import c from 'compact-encoding'

// 0xff is unreachable as a hyperdispatch route prefix, so it marks a version-enveloped op
const SENTINEL = 0xff

/**
 * Prefix an encoded op with the app's contract version.
 *
 * @param {number} version
 * @param {Uint8Array} body
 * @returns {Uint8Array}
 */
export function wrap(version, body) {
  if (version < 0xfd) {
    const out = b4a.allocUnsafe(2 + body.byteLength)
    out[0] = SENTINEL
    out[1] = version
    out.set(body, 2)
    return out
  }
  const st = c.state()
  c.uint.preencode(st, version)
  const out = b4a.allocUnsafe(1 + st.end + body.byteLength)
  out[0] = SENTINEL
  st.buffer = out
  st.start = 1
  st.end = 1 + st.end
  c.uint.encode(st, version)
  out.set(body, st.start)
  return out
}

/**
 * Split an op into contract version and payload, or `null` for bytes with no envelope or a cut one.
 *
 * @param {Uint8Array} buf
 * @returns {{ version: number, body: Uint8Array } | null}
 */
export function unwrap(buf) {
  const len = buf.byteLength
  if (len < 2 || buf[0] !== SENTINEL) return null
  const b1 = buf[1]
  if (b1 < 0xfd) return { version: b1, body: buf.subarray(2) }
  const state = { buffer: buf, start: 1, end: len }
  try {
    const version = c.uint.decode(state)
    return { version, body: buf.subarray(state.start) }
  } catch {
    // any writer can append bytes: a version cut short must not throw inside apply
    return null
  }
}
