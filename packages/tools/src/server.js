import { get, watch } from '@cero-base/cero'

import { Framed, MAX_FRAME } from './protocol.js'

/**
 * A decoded request frame. Carries the correlation `id` and `method`, plus the
 * per-method fields a handler reads: `ref`, `handleId`, `query`, `cancelId`.
 * @typedef {{ id?: number, method?: string, ref?: string, handleId?: string, query?: object, cancelId?: number }} ReqFrame
 *
 * @typedef {{ events?: { snapshot(): unknown, subscribe(fn: (e: object) => void): () => void }, stats?: { snapshot(): unknown, subscribe(fn: (s: object) => void): () => void }, redact?: (ref: string, row: Record<string, unknown>) => Record<string, unknown>, token?: string | null }} ServeOpts
 */

/**
 * Read-only inspection server over a local Duplex `stream`.
 *
 * @param {import('streamx').Duplex} stream  A streamx Duplex carrying length-prefixed JSON frames.
 * @param {import('@cero-base/cero').Context} me  The live root cero handle.
 * @param {ServeOpts} [opts]
 * @returns {{ close(): void }}
 */
export function serve(stream, me, opts) {
  return new TapServer(stream, me, opts)
}

export class TapServer {
  /**
   * @param {import('streamx').Duplex} stream
   * @param {import('@cero-base/cero').Context} me
   * @param {ServeOpts} [opts]
   */
  constructor(stream, me, opts = {}) {
    this.stream = stream
    /** @type {import('@cero-base/cero').Context} */
    this.me = me
    /** @type {(ref: string, row: Record<string, unknown>) => Record<string, unknown>} */
    this.redact = opts.redact || ((ref, row) => row)
    this.opts = opts
    /** @type {Map<number, () => void>} */
    this._tracked = new Map()
    /** @private */
    this._authed = !opts.token
    this.wire = new Framed(stream, (req) => this.onRequest(req))
    // until the token checks out, a frame only needs room for the token
    if (opts.token) this.wire.max = 64 * 1024
    /** @private */
    this._cleanup = () => this._teardown()
    stream.on('close', this._cleanup)
    // a socket reset must not crash the host
    stream.on('error', this._cleanup)
  }

  /**
   * Dispatch an inbound request frame to its named method handler.
   * @param {ReqFrame} req  A decoded request frame, expected to carry `id` and `method`.
   * @returns {Promise<void>}
   */
  async onRequest(req) {
    // a malformed frame (JSON null / scalar) has no method — ignore it
    if (!req || typeof req !== 'object') return
    // the first frame must carry the token, one shot
    if (!this._authed) {
      if (req.token !== this.opts.token) return this.stream.destroy()
      this._authed = true
      this.wire.max = MAX_FRAME
      if (!req.method) return
    }
    const handler = this[req.method]
    if (!handler || !METHODS.has(req.method)) {
      this._send({
        id: req.id,
        ok: false,
        error: `unknown method '${req.method}'`,
        code: 'UNKNOWN'
      })
      return
    }
    try {
      await handler.call(this, req)
    } catch (err) {
      this._send({ id: req.id, ok: false, error: String(err.message || err), code: err.code })
    }
  }

  /**
   * Reply with the root handle and its direct children as `{ id, type }` rows.
   * @param {ReqFrame} req  A request frame carrying `id`.
   * @returns {void}
   */
  handles(req) {
    const me = this.me
    const data = [
      { id: me.id, type: 'root' },
      ...(me.shared?.contexts ?? []).map((c) => ({ id: c.id, type: c.type || null }))
    ]
    this._send({ id: req.id, ok: true, data })
  }

  /**
   * Read a ref once and reply with the redacted result.
   * @param {ReqFrame} req  A request frame carrying `id`, `ref`, `handleId` and `query`.
   * @returns {Promise<void>}
   */
  async get(req) {
    const ref = this._resolveRef(req)
    this._send({ id: req.id, ok: true, data: this._mask(req.ref, await get(ref, req.query)) })
  }

  /**
   * Stream redacted live updates for a ref until cancelled or the stream ends.
   * @param {ReqFrame} req  A request frame carrying `id`, `ref`, `handleId` and `query`.
   * @returns {void}
   */
  watch(req) {
    const ref = this._resolveRef(req)
    const s = watch(ref, req.query)
    this._track(req.id, () => s.destroy())
    s.on('data', (d) => this._send({ id: req.id, frame: this._mask(req.ref, d) }))
    s.on('end', () => this._send({ id: req.id, end: true }))
    // a watch-stream error must not crash the host — end the client stream cleanly
    s.on('error', () => {
      this._drop(req.id)
      this._send({ id: req.id, end: true })
    })
  }

  /**
   * Stream the events source snapshot then live events.
   * @param {ReqFrame} req  A request frame carrying `id`.
   * @returns {void}
   */
  events(req) {
    this._source(req, this.opts.events)
  }

  /**
   * Stream the stats source snapshot then live stats.
   * @param {ReqFrame} req  A request frame carrying `id`.
   * @returns {void}
   */
  stats(req) {
    this._source(req, this.opts.stats)
  }

  /**
   * Stop a tracked stream by id and release its resources.
   * @param {ReqFrame} req  A request frame carrying `cancelId`.
   * @returns {void}
   */
  cancel(req) {
    this._drop(req.cancelId)
  }

  /**
   * Tear down all tracked streams and destroy the underlying stream.
   * @returns {void}
   */
  close() {
    this._teardown()
    this.stream.destroy()
  }

  /** @private */
  _resolveRef(req) {
    const me = this.me
    const handle =
      req.handleId === me.id || !req.handleId
        ? me
        : (me.shared?.contexts ?? []).find((c) => c.id === req.handleId)
    const info = handle?.database?.meta?.refs?.[req.ref]
    if (!handle || !info) throw new CodeError('UNKNOWN', `unknown ref '${req.ref}'`)
    return handle[req.ref]
  }

  /** @private */
  _mask(ref, r) {
    const row = (v) => v && this.redact(ref, v)
    const data = Array.isArray(r.data) ? r.data.map(row) : row(r.data)
    if (!r.changes) return { ...r, data }
    const changes = r.changes.map((c) => ({ ...c, prev: row(c.prev), next: row(c.next) }))
    return { ...r, data, changes }
  }

  /** @private */
  _source(req, src) {
    if (!src) {
      this._send({ id: req.id, end: true })
      return
    }
    const snap = src.snapshot()
    const items = Array.isArray(snap) ? snap : snap == null ? [] : [snap]
    for (const item of items) this._send({ id: req.id, frame: item })
    const off = src.subscribe((e) => this._send({ id: req.id, frame: e }))
    this._track(req.id, off)
  }

  /** @private */
  _track(id, off) {
    this._tracked.set(id, off)
  }

  /** @private */
  _drop(id) {
    const off = this._tracked.get(id)
    if (off) {
      this._tracked.delete(id)
      off()
    }
  }

  /** @private */
  _send(obj) {
    this.wire.send(obj)
  }

  /** @private */
  _teardown() {
    for (const off of this._tracked.values()) off()
    this._tracked.clear()
  }
}

const METHODS = new Set(['handles', 'get', 'watch', 'events', 'stats', 'cancel'])

class CodeError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}
