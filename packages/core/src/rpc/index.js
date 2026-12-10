import ReadyResource from 'ready-resource'
import safetyCatch from 'safety-catch'
import FramedStream from 'framed-stream'
import b4a from 'b4a'
import c from 'compact-encoding'

import { getEncoding } from '../lib/spec/index.js'
import { CeroError } from '../lib/errors.js'

const EMPTY = b4a.alloc(0)
const ROWS = getEncoding('@cero/rows')
const CREATE = getEncoding('@cero/create')

/**
 * Shared RPC peer: wraps an IPC duplex in a length-framed stream and constructs the spec's
 * hrpc binding.
 */
class RPCPeer extends ReadyResource {
  /**
   * @param {object} opts
   * @param {import('streamx').Duplex} opts.ipc           Duplex IPC stream (e.g. a socket or pipe).
   * @param {import('./index.js').Spec} opts.spec         Spec object exposing `rpc` and `schema`.
   */
  constructor({ ipc, spec } = {}) {
    super()
    if (!ipc) throw CeroError.REQUIRED('ipc')
    if (!spec) throw CeroError.REQUIRED('spec')
    if (!spec.rpc) throw CeroError.REQUIRED('spec.rpc')

    this.ipc = ipc
    this.spec = spec
    /** @type {import('framed-stream')} */
    this.framed = new FramedStream(ipc)
    this.rpc = new spec.rpc(this.framed)
    this.framed.pause()
  }

  /** @private */
  async _open() {
    if (!this.spec.codec) bindCodec(this.spec)
    this.framed.resume()
  }

  /** @private */
  async _close() {
    if (this.framed && !this.framed.destroyed) {
      try {
        this.framed.destroy()
      } catch (err) {
        safetyCatch(err)
      }
    }
  }
}

/**
 * Server-side RPC adapter — serves the spec's handlers over the framed IPC
 * stream. All wiring lives in {@link RPCPeer}; this is the server-named role.
 */
export class RPCServer extends RPCPeer {}
/**
 * Client-side RPC adapter — issues requests over the framed IPC stream.
 * All wiring lives in {@link RPCPeer}; this is the client-named role.
 */
export class RPCClient extends RPCPeer {}

/**
 * @typedef {object} Spec
 * @property {{ encode: (type: string, value: unknown) => Uint8Array, decode: (type: string, buf: Uint8Array) => unknown }} schema   hyperschema-shaped module.
 * @property {new (stream: import('streamx').Duplex) => object} [rpc]                                    hrpc constructor used by RPCServer/RPCClient.
 * @property {Codec} [codec]                                                                             Filled in by `bindCodec`.
 *
 * @typedef {object} Codec
 * @property {(type: string, row: Record<string, unknown>) => Uint8Array} encodeRow
 * @property {(type: string, buf: Uint8Array) => Record<string, unknown>} decodeRow
 * @property {(type: string, rows: Record<string, unknown>[]) => Uint8Array} encodeRows
 * @property {(type: string, buf: Uint8Array) => Record<string, unknown>[]} decodeRows
 * @property {(row: Record<string, unknown>) => Uint8Array} encodeCreate
 * @property {(buf: Uint8Array) => Record<string, unknown>} decodeCreate
 * @property {(handle: Record<string, { schema?: string }>, op: string, data: unknown) => Uint8Array} encodeAction
 * @property {(handle: Record<string, { schema?: string }>, op: string, buf: Uint8Array) => unknown} decodeAction
 */

/**
 * Attach a `codec` namespace to a hyperschema-shaped `spec`.
 *
 * @param {Spec} spec
 * @returns {Spec}
 */
export function bindCodec(spec) {
  if (!spec) throw CeroError.REQUIRED('spec')
  const { schema } = spec
  if (!schema) throw CeroError.REQUIRED('spec.schema')

  const actionSchema = (handle, op) => {
    const ref = handle?.[op]
    if (!ref?.schema) throw CeroError.UNKNOWN('action', op)
    return ref.schema
  }

  spec.codec = {
    encodeRow: (type, row) => (row == null ? EMPTY : schema.encode(type, row)),
    decodeRow: (type, encoded) => (encoded?.length ? schema.decode(type, encoded) : undefined),
    encodeRows: (type, rows) =>
      c.encode(ROWS, { data: (rows ?? []).map((row) => schema.encode(type, row)) }),
    decodeRows(type, encoded) {
      if (!encoded?.length) return []
      const { data } = c.decode(ROWS, encoded)
      return (data || []).map((encodedRow) => schema.decode(type, encodedRow))
    },
    encodeCreate: (row) => (row == null ? EMPTY : c.encode(CREATE, row)),
    decodeCreate: (encoded) => (encoded?.length ? c.decode(CREATE, encoded) : {}),
    encodeAction: (handle, op, data) => {
      const type = actionSchema(handle, op)
      return data == null ? EMPTY : schema.encode(type, data)
    },
    decodeAction: (handle, op, encoded) => {
      const type = actionSchema(handle, op)
      return encoded?.length ? schema.decode(type, encoded) : undefined
    }
  }
  return spec
}
