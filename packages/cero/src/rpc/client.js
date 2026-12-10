import { Readable } from 'streamx'
import b4a from 'b4a'
import AbortController from 'bare-abort-controller'
import { RPCClient, bindCodec } from '@cero-base/core/rpc'
import { CeroError } from '@cero-base/core/errors'
import { checkFields, checkRequired } from '@cero-base/core/utils'
import c from 'compact-encoding'
import z32 from 'z32'
import { decodeId, servedType } from '@cero-base/core/blobs/codec'

import { Ref } from '../lib/refs.js'
import { muted, wire } from '../lib/line.js'
import { Media, bindings } from '../lib/media.js'
import { follow } from './push.js'
import * as verbs from '../lib/operators.js'
import { t, schema } from '../lib/spec.js'

// hooks and batches take functions: they run where the data lives, never in the UI
const { before, after, tx, ...remote } = verbs

export const {
  put,
  set,
  get,
  del,
  watch,
  call,
  supports,
  open,
  invite,
  revoke,
  rotate,
  accept,
  deny,
  leave,
  removed,
  close,
  cancel,
  suspend,
  resume,
  activate,
  deactivate,
  phrase,
  nearby,
  dial,
  end,
  mute,
  unmute,
  share,
  unshare
} = remote
export { t, schema }

/**
 * @typedef {import('@cero-base/core/rpc').RPCClient} BaseRPCClient
 *
 * @typedef {import('../lib/spec.js').RefInfo} RefInfo
 * @typedef {import('../lib/spec.js').Spec} Spec
 * @typedef {import('../lib/spec.js').Row} Row
 * @typedef {import('../lib/operators.js').SingleResult} SingleResult
 * @typedef {import('../lib/operators.js').ListResult} ListResult
 *
 * @typedef {object} HandleStub
 * @property {string} id
 * @property {string} type
 * @property {string|null} name
 *
 * @typedef {(Client | Handle) & Record<string, Ref>} Context  A UI's root or handle: the verbs take it like an in-process one.
 *
 * @typedef {object} ClientOpts
 * @property {(err: Error) => void} [onerror]  Where the worker's background errors go, the console without one.
 * @property {import('./push.js').Messaging} [push]  The platform's messaging service, to follow the handles' push topics.
 * @property {string} [phrase]  On a worker whose store is new, it recovers the identity of this phrase, as `cero(dir, spec, { phrase })`.
 * @property {string} [invite]  On a worker whose store is new, it links to the identity of this device invite, as `cero(dir, spec, { invite })`.
 * @property {(id: string) => void} [onrequest]  With `invite`: the request's id as it is sent.
 * @property {import('../lib/media.js').Bindings} [webrtc]  The WebRTC a line's media runs on, `react-native-webrtc`; a window's own without it.
 */

const blobIdEnc = {
  preencode(state, b) {
    c.uint.preencode(state, b.blockOffset)
    c.uint.preencode(state, b.blockLength)
    c.uint.preencode(state, b.byteOffset)
    c.uint.preencode(state, b.byteLength)
  },
  encode(state, b) {
    c.uint.encode(state, b.blockOffset)
    c.uint.encode(state, b.blockLength)
    c.uint.encode(state, b.byteOffset)
    c.uint.encode(state, b.byteLength)
  },
  decode(state) {
    return {
      blockOffset: c.uint.decode(state),
      blockLength: c.uint.decode(state),
      byteOffset: c.uint.decode(state),
      byteLength: c.uint.decode(state)
    }
  }
}

// the same row-ops surface as a local handle, routed over the wire
const operators = {
  _local: false,

  /**
   * @param {string} name @returns {RefInfo|undefined}
   * @private
   */
  _refInfo(name) {
    const refs = this._local ? this.spec.meta.local?.refs : this.spec.meta.refs
    return refs?.[name]
  },

  /**
   * @returns {import('@cero-base/core/rpc').Codec}
   * @private
   */
  _codec() {
    return this._local ? this.spec.local.codec : this.spec.codec
  },

  /** @param {string} name @returns {string|undefined} */
  schemaOf(name) {
    return this._refInfo(name)?.schema
  },

  // the worker's file server, reached with the base and token learned at init
  /** @private */
  _link(id) {
    const root = this.parent || this
    const base = root._fileBase || ''
    const token = root._fileToken || ''
    const { coreKey, blobId, type } = decodeId(id)
    const served = servedType(type)
    const key = z32.encode(coreKey)
    const blob = z32.encode(c.encode(blobIdEnc, blobId))
    const tok = token ? `&token=${token}` : ''
    return `${base}/?key=${key}&blob=${blob}&type=${encodeURIComponent(served)}${tok}`
  },

  /**
   * Augment a decoded row (or array of rows) to resolve file-typed fields to `{ id, type,
   * size, url }` objects.
   *
   * @param {string} name
   * @param {Row | Row[] | null} data
   * @returns {Row | Row[] | null}
   * @private
   */
  _resolveFiles(name, data) {
    if (data == null) return data
    const info = this._refInfo(name)
    if (Array.isArray(data)) return data.map((row) => this._resolveRow(name, info, row))
    return this._resolveRow(name, info, data)
  },

  /** @private */
  _resolveRow(name, info, row) {
    if (!row || typeof row !== 'object') return row
    if (info?.internal && info?.verb === 'file') {
      if (!row.id) return row
      try {
        const { type, blobId } = decodeId(row.id)
        return { ...row, type, size: blobId.byteLength, url: this._link(row.id) }
      } catch {
        return row
      }
    }
    const fileFields = info?.files
    if (!fileFields || !fileFields.length) return row
    const out = { ...row }
    for (const f of fileFields) {
      const v = out[f]
      if (v == null) continue
      try {
        const { type, blobId } = decodeId(v)
        out[f] = { id: v, type, size: blobId.byteLength, url: this._link(v) }
      } catch {
        // leave as-is if not a valid file id
      }
    }
    return out
  },

  /**
   * Insert a row over the wire.
   *
   * @param {string} name
   * @param {Row} row
   * @returns {Promise<SingleResult>}
   */
  async put(name, row) {
    const codec = this._codec()
    const schema = this.schemaOf(name)
    if (name === 'files') {
      const res = await this.rpc.addFile({
        handle: this.id,
        data: row.data,
        name: row.name || '',
        type: row.type || ''
      })
      const decoded = codec.decodeRow(schema, res.data)
      return { data: this._resolveRow(name, this._refInfo(name), decoded) }
    }
    const res = await this.rpc.addRow({
      handle: this.id,
      ref: name,
      data: this._encode(name, row, true).data,
      local: this._local
    })
    return { data: codec.decodeRow(schema, res.data) }
  },

  /**
   * Upsert a row over the wire. Pass `{ upsert: false }` to update-only.
   *
   * @param {string} name
   * @param {Row} row
   * @param {{ upsert?: boolean }} [opts]
   * @returns {Promise<SingleResult | null>}
   */
  async set(name, row, opts) {
    const codec = this._codec()
    const schema = this.schemaOf(name)
    const { data, fields } = this._encode(name, row, false)
    const res = await this.rpc.set({
      handle: this.id,
      ref: name,
      data,
      fields,
      local: this._local,
      noUpsert: opts?.upsert === false || undefined
    })
    return res.data ? { data: codec.decodeRow(schema, res.data) } : null
  },

  /**
   * Read a row (by id string) or a list (by query object). Mirrors the
   * `Storage.get` contract.
   *
   * @param {string} name
   * @param {string | Record<string, unknown>} [query]
   * @returns {Promise<SingleResult | ListResult>}
   */
  async get(name, query) {
    const one = typeof query === 'string' || this._refInfo(name)?.kind === 'single'
    const res = await this.rpc.get({
      handle: this.id,
      ref: name,
      query: toWire(query),
      local: this._local
    })
    return this._read(name, one, res)
  },

  /**
   * The typed row and the indexes of the declared fields it carries, checked as the worker
   * would: the encoder drops an undeclared field and fails on a missing required one.
   *
   * @param {string} name
   * @param {Row} row
   * @param {boolean} whole  A put's row; a set's may leave fields out.
   * @returns {{ data: Uint8Array, fields: number[] }}
   * @private
   */
  _encode(name, row, whole) {
    const info = this._refInfo(name)
    checkFields(name, info, row)
    if (whole) checkRequired(name, info, row)
    const declared = info?.fields || []
    const fields = Object.keys(row)
      .map((k) => declared.indexOf(k))
      .filter((i) => i !== -1)
    return { data: this._codec().encodeRow(this.schemaOf(name), filled(row, info)), fields }
  },

  /**
   * Decode a result: one row or null when `one`, the list with its counts otherwise.
   *
   * @param {string} name
   * @param {boolean} one
   * @param {{ data: Uint8Array | null, total?: number, size?: number }} res
   * @returns {SingleResult | ListResult}
   * @private
   */
  _read(name, one, res) {
    const codec = this._codec()
    const schema = this.schemaOf(name)
    if (one) return { data: this._resolveFiles(name, codec.decodeRow(schema, res.data) ?? null) }
    return {
      data: this._resolveFiles(name, codec.decodeRows(schema, res.data)),
      total: res.total === -1 ? null : res.total,
      size: res.size
    }
  },

  /**
   * Delete a row by id.
   *
   * @param {string} name
   * @param {string} [id]
   * @returns {Promise<void>}
   */
  async del(name, id) {
    await this.rpc.del({ handle: this.id, ref: name, id, local: this._local })
  },

  /**
   * Live snapshot stream. Re-emits the latest `get()` shape on every
   * underlying mutation. Destroy the stream to stop watching.
   *
   * @param {string} name
   * @param {string | Record<string, unknown>} [query]
   * @returns {import('streamx').Readable}
   */
  watch(name, query) {
    const one = typeof query === 'string' || this._refInfo(name)?.kind === 'single'
    const wire = this.rpc.watch({
      handle: this.id,
      ref: name,
      query: toWire(query),
      local: this._local
    })
    const out = new Readable({
      predestroy() {
        wire.destroy()
      }
    })
    // a list arrives as the part that changed: the rows it keeps stay the same objects for the app,
    // and each snapshot is a list of its own, the app's to sort
    let list = []
    wire.on('data', (frame) => {
      const res = this._read(name, one, frame)
      if (!one) {
        list = list.slice(0, frame.start).concat(res.data, list.slice(frame.start + frame.drop))
        res.data = list.slice()
      }
      out.push(res)
    })
    // end exactly once whether the wire ends or the server destroys it (handle close)
    let ended = false
    const end = () => {
      if (ended || out.destroyed) return
      ended = true
      out.push(null)
    }
    wire.on('end', end)
    wire.on('close', end)
    // the channel tears the stream down on client close — that is an end,
    // not a failure
    wire.on('error', (err) => (err.code === 'CHANNEL_CLOSED' ? end() : out.destroy(err)))
    return out
  },

  /**
   * Invoke a named action ref over the wire.
   *
   * @param {string} op
   * @param {Row} [data]
   * @returns {Promise<void>}
   */
  async call(op, data) {
    const schema = this.schemaOf(op)
    const codec = this._codec()
    const encoded = data ? codec.encodeAction({ [op]: { schema } }, op, data) : null
    await this.rpc.call({ handle: this.id, op, data: encoded })
  },

  // the verbs in lib/operators.js land here, and cross to the worker, which runs the same operator

  // the handle it is delivered `from` crosses as its id
  /** @private */
  _invite(opts) {
    return this._verb('invite', { ...opts, from: opts.from?.id ?? opts.from })
  },

  /** @private */
  _revoke(invite) {
    return this._verb('revoke', invite)
  },

  /** @private */
  _rotate() {
    return this._verb('rotate')
  },

  /** @private */
  _answer(id, { accept, role, reason }) {
    return accept ? this._verb('accept', { id }, { role }) : this._verb('deny', { id }, reason)
  },

  /** @private */
  async _leave() {
    await this.rpc.leave({ handle: this.id })
  },

  /** @private */
  _removed(id) {
    return this._verb('removed', id)
  },

  /** @private */
  _cancel(invite) {
    return this._verb('cancel', invite)
  },

  /** @private */
  _suspend() {
    return this._verb('suspend')
  },

  /** @private */
  _resume() {
    return this._verb('resume')
  },

  /** @private */
  _active(on) {
    return this._verb(on ? 'activate' : 'deactivate')
  },

  /** @private */
  _phrase() {
    return this._verb('phrase')
  },

  /** @private */
  _receive(payload) {
    return this._verb('receive', payload)
  },

  /** @private */
  _nearby(on, opts) {
    return this._verb('nearby', on, opts)
  },

  /** @private */
  _send(address, data, opts) {
    return this._verb('send', address, data, opts)
  },

  /** @private */
  _inbox() {
    throw CeroError.INVALID('inbox runs where cero runs, not over RPC')
  },

  // the worker joins the call; the stream stays with the UI, which holds the media
  /** @private */
  async _dial({ stream = null, ...opts }) {
    // the stream stays here: what it starts with off is all the worker hears of it
    const { id } = await this._verb('dial', { ...opts, off: muted(stream) })
    const root = this.parent || this
    // the worker answers with the room's open line: this side keeps the one it has, and its media
    const open = root._lines.get(id)
    if (open) return open
    const line = new Line(root, id, stream, this.spec)
    root._lines.set(id, line)
    line.signal.addEventListener('abort', () => root._lines.delete(id))
    return line
  },

  /** @private */
  async _verb(verb, ...args) {
    const { data } = await this.rpc.verb({
      handle: this.id,
      verb,
      args: c.encode(c.any, given(args))
    })
    return data ? c.decode(c.any, data) : undefined
  }
}

/**
 * Switch the app to the identity of a recovery phrase, as `cero.restore` does in the worker: the
 * client is then that identity.
 *
 * @param {Client} me
 * @param {string} phrase
 * @returns {Promise<Client>}
 */
export async function restore(me, phrase) {
  me._identify(await me.rpc.restore({ phrase }))
  return me
}

/**
 * Link the app to the identity behind a device invite, as `cero.link` does in the worker: the
 * client is then that identity. `onrequest` gets the request's id as it is sent.
 *
 * @param {Client} me
 * @param {string} invite
 * @param {{ onrequest?: (id: string) => void }} [opts]
 * @returns {Promise<Client>}
 */
export function link(me, invite, { onrequest } = {}) {
  return new Promise((resolve, reject) => {
    const wire = me.rpc.link({ invite })
    wire.on('data', (frame) => {
      if (frame.request) onrequest?.(frame.request)
      else me._identify(frame)
    })
    wire.on('error', reject)
    wire.on('end', () => resolve(me))
    wire.on('close', () => reject(CeroError.INVALID('link: the worker closed the stream')))
  })
}

/**
 * Per-device `local`-namespace surface on a Client.
 */
class LocalRefs {
  /** @param {Client} client */
  constructor(client) {
    Object.assign(this, operators)
    this.parent = client
    this.spec = client.spec
    this.store = this
    /** @private */
    this._local = true
    const refs = client.spec.meta.local?.refs || {}
    const exposed = Object.fromEntries(Object.entries(refs).filter(([, info]) => !info.internal))
    Ref.attach(this, exposed)
  }

  /** Underlying RPC channel borrowed from the parent. */
  get rpc() {
    return this.parent.rpc
  }

  /**
   * The root's id: local ops resolve against the root's local store.
   *
   * @returns {string | null}
   */
  get id() {
    return this.parent.id
  }
}

/**
 * IPC-side RPC client for cero. Wraps an `hrpc` channel and exposes the same
 * handle/ref/row API as a local cero instance, transparently routing every operation
 * across the wire.
 */
export class Client extends RPCClient {
  /**
   * @param {import('streamx').Duplex} ipc  Framed IPC stream (must be writable).
   * @param {Spec} spec  Compiled cero spec (schema + rpc + handles).
   * @param {ClientOpts} [opts]
   */
  constructor(ipc, spec, { onerror, push, phrase, invite, onrequest, webrtc } = {}) {
    super({ ipc, spec })
    /** @private */
    this._how = { phrase, invite, onrequest }
    /** @private */
    this._webrtc = bindings(webrtc)
    /** @private */
    this._push = push || null
    // the lines open in this UI, by id
    /** @private @type {Map<string, Line>} */
    this._lines = new Map()
    if (spec.local?.schema && !spec.local.codec) bindCodec(spec.local)
    Object.assign(this, operators)
    /** @private */
    this._onerror = onerror || ((err) => console.error(err))
    /** @type {string | null} */
    this.id = null
    /** @type {{ id: string, name: string | null } | null} */
    this.device = null
    this.store = this
    this.local = null
  }

  // the worker's background errors, delivered the way a local root delivers them
  /** @private */
  _pumpErrors() {
    const report = this._onerror
    const pump = async () => {
      for await (const { message, code, stack, reason } of this.rpc.errors({})) {
        report(
          Object.assign(
            new Error(message),
            code && { code },
            stack && { stack },
            reason && { reason }
          )
        )
      }
    }
    pump().catch((err) => {
      if (err.code !== 'PREMATURE_CLOSE' && err.code !== 'CHANNEL_CLOSED') report(err)
    })
  }

  /** @private */
  async _open() {
    await super._open()
    const { phrase, invite, onrequest } = this._how
    // a worker on a new store opens as these say; on one with an identity they switch to another
    if (phrase) await restore(this, phrase)
    else if (invite) await link(this, invite, { onrequest })
    else this._identify(await this.rpc.init({}))
    Ref.attach(this, /** @type {Spec} */ (this.spec).meta.refs)
    if (/** @type {Spec} */ (this.spec).meta.local?.refs) this.local = new LocalRefs(this)
    this._pumpErrors()
    if (this._push) this._unfollow = follow(this, this._push)
  }

  /** @private */
  async _close() {
    if (this._unfollow) this._unfollow()
    await super._close()
  }
  // the worker's answer to init and to restore: who this UI is, and where its files are served
  /** @private */
  _identify(res) {
    this.id = res.id
    this.device = device(res)
    /** @private */
    this._fileBase = res.fileBase || ''
    /** @private */
    this._fileToken = res.fileToken || ''
  }

  /**
   * Create a new child handle of the given type.
   *
   * @param {string} type
   * @param {{ name?: string | null }} [opts]
   * @returns {Promise<Handle>}
   * @private
   */
  async _create(type, opts = {}) {
    const stub = await this.rpc.addHandle({
      ref: type,
      handle: this.id,
      data: this.spec.codec.encodeCreate({ name: opts.name })
    })
    return new Handle(this, stub.id, stub.type, stub.name || null)
  }

  /**
   * Load an existing child handle by id.
   *
   * @param {string} type
   * @param {string} id
   * @returns {Promise<Handle>}
   * @private
   */
  async _load(type, id) {
    const stub = await this.rpc.openHandle({ parent: this.id, row: id, type })
    return new Handle(this, stub.id, stub.type, stub.name || null)
  }

  /**
   * Join a child handle via invite.
   *
   * @param {string} invite
   * @param {string} type
   * @returns {Promise<Handle>}
   * @private
   */
  async _join(invite, type) {
    const stub = await this.rpc.join({ parent: this.id, ref: type, invite })
    if (stub.denied) throw CeroError.DENIED(stub.reason || null)
    return new Handle(this, stub.id, stub.type, stub.name || null)
  }
}

/**
 * Client-side proxy for a remote handle. Exposes the same row-ops surface as `Client` but
 * scoped to a single child handle id, and routes every call through the parent's RPC
 * channel.
 */
class Handle {
  /**
   * @param {Client} parent
   * @param {string} id
   * @param {string} type
   * @param {string|null} name
   */
  constructor(parent, id, type, name) {
    Object.assign(this, operators)
    this.parent = parent
    this.id = id
    this.type = type
    this.name = name
    this.spec = /** @type {Spec} */ (parent.spec).handles[type]
    if (!this.spec.codec) bindCodec(this.spec)
    this.store = this
    Ref.attach(this, this.spec.meta.refs)
  }

  /** Underlying RPC channel borrowed from the parent. */
  get rpc() {
    return this.parent.rpc
  }

  close() {
    return this.parent.rpc.closeHandle({ handle: this.id })
  }
}

/**
 * Client-side proxy for a line the worker dialed: its refs reach the worker's line by its id, and its
 * signal fires once the worker ends the line's peers. With WebRTC in the UI, the media runs here,
 * through the ports the worker holds to the other devices.
 */
class Line {
  /**
   * @param {Client} parent
   * @param {string} id
   * @param {MediaStream | null} stream
   * @param {import('../lib/spec.js').Spec} spec  The room's.
   */
  constructor(parent, id, stream, spec) {
    Object.assign(this, operators)
    this.parent = parent
    this.id = id
    this.spec = wire(spec)
    this.store = this
    const { refs } = this.spec.meta
    this.audio = new Ref(this, 'audio', 'lane')
    this.video = new Ref(this, 'video', 'lane')
    this.screen = new Ref(this, 'screen', 'lane')
    this.peers = new Ref(this, 'peers', 'collection', refs.peers.schema)
    /** @private */
    this._stream = stream
    /** @private */
    this._ac = new AbortController()
    /** @private */
    this._owned = new Set()
    /** @private */
    this._fns = new Set()
    /** @private @type {import('streamx').Readable[]} */
    this._feeds = []
    /** @private @type {Promise<unknown> | null} */
    this._released = null
    /** @private */
    const lane = (name) => ({ get: () => this._on(name), watch: (fn) => this._onPeers(fn) })
    /** @private */
    this._live = {
      peers: { get: () => this._peers(), watch: (fn) => this._onPeers(fn) },
      audio: lane('audio'),
      video: lane('video'),
      screen: lane('screen')
    }
    // what the worker's side is now, for the WebRTC here
    /** @private @type {import('../lib/media.js').Bridge} */
    this._bridge = { self: null, peers: [] }
    const webrtc = parent._webrtc
    const report = (err) => this.signal.aborted || parent._onerror(err)
    /** @private */
    this._media = webrtc
      ? new Media(webrtc, {
          send: (peer, port, data) => this._verb('signal', peer, port, data).catch(report),
          onchange: () => this._changed(),
          onerror: report,
          onlevel: (level) => this._verb('level', level).catch(report)
        })
      : null
    const peers = this.watch('peers')
    peers.on('data', () => this._changed())
    peers.on('error', () => {})
    peers.on('close', () => this._shut())
    // this device's lanes: what a lane reads as, and where the WebRTC here starts from
    this._follow('_lanes', (self) => {
      this._bridge.self = self ?? null
      this._changed()
    })
    if (!this._media) return
    this._media.share(stream)
    this._follow('_ports', (ports) => (this._bridge.peers = ports))
  }

  /** @private */
  _follow(name, take) {
    const feed = this.watch(name)
    feed.on('data', ({ data }) => {
      take(data)
      this._media?.update(this._bridge)
    })
    feed.on('error', () => {})
    this._feeds.push(feed)
  }

  /**
   * Tie a watch to the line: it ends when the line closes.
   *
   * @template {import('streamx').Readable} T
   * @param {T} stream
   * @returns {T}
   */
  own(stream) {
    if (this.signal.aborted) {
      stream.push(null)
      return stream
    }
    this._owned.add(stream)
    stream.once('close', () => this._owned.delete(stream))
    return stream
  }

  /** Underlying RPC channel borrowed from the parent. */
  get rpc() {
    return this.parent.rpc
  }

  /** @returns {AbortSignal} fires when the line closes */
  get signal() {
    return this._ac.signal
  }

  close() {
    this._media?.close()
    return this._release()
  }

  // once: the worker keeps a line that closed until this side lets it go
  /** @private */
  _release() {
    return (this._released ??= this.rpc.closeHandle({ handle: this.id }))
  }

  /** @private */
  async _finish() {
    if (this.signal.aborted) throw CeroError.CLOSED('Line')
    await this._verb('end')
  }

  // the local tracks at once, then the flag every device sees
  /** @private */
  async _lane(lane, on) {
    if (this.signal.aborted) throw CeroError.CLOSED('Line')
    this._media?.lane(lane, on)
    await this._verb('lane', lane, on)
  }

  // a stream never crosses: it stays with the WebRTC here
  /** @private */
  async _share(kind, stream) {
    if (this.signal.aborted) throw CeroError.CLOSED('Line')
    if (kind !== 'screen') return this._media?.share(stream)
    // with no WebRTC here there is no screen to show; taking one down is for any side to say
    if (!this._media && stream) return
    this._media?.present(stream)
    await this._verb('lane', 'screen', !!stream)
  }

  /** @private */
  async _peers() {
    if (this.signal.aborted) return { data: [], total: 0, size: 0 }
    const res = await this.get('peers')
    // a stream never crosses: with no WebRTC here there is none
    const media = (row) => this._media?.entry(row.id, row.sharing) ?? { stream: null, screen: null }
    return { ...res, data: res.data.map((row) => ({ ...row, ...media(row) })) }
  }

  // a lane reads as on or off, as this device's row shows it in the worker
  /** @private */
  async _on(name) {
    if (this.signal.aborted) return { data: null }
    return { data: (await this.get('_lanes')).data?.[name] ?? null }
  }

  /** @private */
  _onPeers(fn) {
    this._fns.add(fn)
    return () => this._fns.delete(fn)
  }

  /** @private */
  _changed() {
    for (const fn of this._fns) fn()
  }

  /** @private */
  _shut() {
    this._media?.close()
    for (const feed of this._feeds) feed.destroy()
    this._fns.clear()
    for (const stream of [...this._owned]) stream.push(null)
    this._ac.abort()
    this._release().catch(() => {})
  }
}

/**
 * Construct a `Client`, wait for `init` to complete, and return it.
 *
 * @param {import('streamx').Duplex} ipc
 * @param {Spec} spec
 * @param {ClientOpts} [opts]
 * @returns {Promise<Client>}
 */
export async function connect(ipc, spec, opts) {
  const client = new Client(ipc, spec, opts)
  await client.ready()
  return client
}

/**
 * Symmetric client entry. Mirrors the main `cero`, but `cero(ipc, spec)` connects to a
 * server (via `connect`) instead of opening a local store.
 *
 * @param {import('streamx').Duplex} ipc  Framed IPC duplex stream.
 * @param {Spec} spec  Built cero spec.
 * @param {ClientOpts} [opts]
 * @returns {Promise<Context>}
 */
function start(ipc, spec, opts) {
  return /** @type {Promise<Context>} */ (connect(ipc, spec, opts))
}

/** @type {typeof start & typeof remote & { connect: typeof connect, restore: typeof restore, link: typeof link, t: typeof t, schema: typeof schema }} */
export const cero = Object.assign(start, remote, { connect, restore, link, t, schema })

// the same shape a local root has
function device({ deviceId, deviceName }) {
  return deviceId ? { id: deviceId, name: deviceName || null } : null
}

// the typed row carries an id and every required field: what a row leaves out is filled, the
// worker keeps only the fields sent
function filled(row, info) {
  let out = row.id === undefined ? { id: '', ...row } : row
  for (const key in info?.required) {
    if (out[key] == null) out = { ...out, [key]: ZERO[info.required[key]] }
  }
  return out
}

const ZERO = {
  string: '',
  file: '',
  json: null,
  uint: 0,
  int: 0,
  bool: false,
  bytes: b4a.alloc(0),
  fixed32: b4a.alloc(32),
  fixed64: b4a.alloc(64)
}

// c.any carries undefined as null, and in a query undefined is absent
function toWire(query) {
  if (query === undefined) return null
  return c.encode(c.any, query && typeof query === 'object' ? defined(query) : query)
}

// an option or a last argument left undefined stays absent, so the operator's default applies
function given(args) {
  const out = args.map((arg) => (arg?.constructor === Object ? defined(arg) : arg))
  while (out.length && out[out.length - 1] === undefined) out.pop()
  return out
}

function defined(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined))
}
