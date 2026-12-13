import c from 'compact-encoding'
import AbortController from 'bare-abort-controller'
import { CeroError } from '@cero-base/core'
import { RPCServer } from '@cero-base/core/rpc'
import { Context } from '../contexts/context.js'
import { PrivateContext } from '../contexts/private.js'
import * as operators from '../operators/worker.js'
import { peek } from '../operators/peek.js'
import { Lanes } from '../calls/lanes.js'
import { BRIDGE } from '../operators/calls.js'
import { TASKS_TABLE, RPC_VERBS } from '../lib/constants.js'
import { changedPart } from '../lib/changes.js'

/**
 * @typedef {import('../lib/spec.js').Spec} Spec
 */

/**
 * @typedef {object} ServerOpts
 * @property {string} storage   Directory passed to `cero()` for the local store.
 * @property {string} [name]    Optional display name forwarded to `cero()`.
 * @property {Array<{ host: string, port: number }>} [bootstrap]  Custom DHT bootstrap.
 * @property {boolean} [isMobile]
 * @property {(err: Error) => void} [onerror]
 */
const RUN = { ...operators, ...BRIDGE }

class Server extends RPCServer {
  constructor(ipc, spec, { storage, onerror = console.error, ...options } = {}) {
    if (!storage) throw CeroError.REQUIRED('storage')
    super({ ipc, spec })
    this.storage = storage
    this.options = options
    this.onerror = onerror
    this.me = null
    this._starting = null
    this.contexts = new Map()
    this.held = new Map()
    this.streams = new Set()
    this.errors = new Set()
    this.stop = new AbortController()
    const { rpc } = this
    rpc.onInit(() => this._asked(() => this._letGo().then(() => this._as())))
    rpc.onRestore(({ phrase, from }) => this._asked(() => this._as({ phrase }, from)))
    rpc.onLink((stream) => this._link(stream))
    rpc.onVerb((asked) => this._asked(() => this._verb(asked)))
    rpc.onWatch((stream) => this._watch(stream))
    rpc.onErrors((stream) => this._follow(stream, this.errors))
    this.framed.once('close', () => this.closing || this._letGo().catch((err) => this._report(err)))
  }

  get id() {
    return this.me?.id
  }

  get identity() {
    return this.me?.identity
  }

  async _open() {
    await super._open()
    const held = await peek(this.storage, this.spec, this.options)
    if (held) this._start().catch((err) => this.closing || this._report(err))
  }

  async _close() {
    this.stop.abort()
    await this._starting?.catch(() => {})
    await this._becoming?.catch(() => {})
    await this.me?.close()
    await super._close()
  }

  _start(how) {
    const onError = (err) => this._report(err)
    const options = { ...this.options, ...how, onerror: onError, signal: this.stop.signal }
    const launched = PrivateContext.launch(this.storage, this.spec, options)
    const starting = launched.then((me) => this._adopt(me))
    starting.catch(() => this._starting === starting && (this._starting = null))
    return (this._starting = starting)
  }

  async _as({ phrase, invite, onpairing } = {}, from) {
    const held = this._starting
    if (from && !held) throw CeroError.INVALID('no current device')
    await (held ?? this._start({ phrase, invite, onpairing, ...(invite && { replyTimeout: 0 }) }))
    if (from) {
      if (from !== this.me.device.id) throw CeroError.INVALID('wrong device')
      this._becoming = operators.switch(this.me, { phrase, invite, onpairing })
      this._adopt(await this._becoming)
    } else if (
      held &&
      (invite != null || (phrase != null && phrase !== this.me.identity.toPhrase()))
    ) {
      throw CeroError.INVALID('set up already')
    }
    const { id, device } = this.me
    return { id, deviceId: device.id, deviceName: device.options.name ?? '' }
  }

  _adopt(me) {
    if (me === this.me) return
    this.me = me
    this.contexts = new Map([[me.id, me]])
    this.held.clear()
  }

  async _asked(fn) {
    try {
      await this.ready()
      return await fn()
    } catch (err) {
      throw Object.assign(new Error(err.message), { code: err.code })
    }
  }

  _report(err) {
    if (!this.errors.size) return this.onerror(err)
    const { message = String(err), code, stack, reason } = err ?? {}
    for (const stream of this.errors) stream.write({ message, code, stack, reason })
  }

  async _verb({ handle, verb, args }) {
    const [ref, local, ...rest] = c.decode(c.any, args)
    if (!RPC_VERBS.includes(verb)) throw CeroError.UNKNOWN('verb', verb)
    if (verb === 'close' && handle === this.me?.id) return { data: c.encode(c.any, {}) }
    let reply
    try {
      const target = this._target(handle, ref, local)
      reply = this._crossing(await RUN[verb](target, ...rest))
    } catch (err) {
      if (!CeroError.isCeroError(err)) this._report(err)
      if (err.code !== 'DENIED') throw err
      reply = { denied: err.reason ?? null }
    }
    if (verb === 'erase') {
      this.me = this._starting = null
      this.contexts.clear()
      this.held.clear()
    }
    if (verb === 'close' || verb === 'leave') this._release(handle)
    return { data: c.encode(c.any, reply) }
  }

  _target(handle, ref, local) {
    const ctx = this.contexts.get(handle)
    if (!ctx) throw CeroError.UNKNOWN('context', handle)
    if (ref == null) return ctx
    if (ctx instanceof Lanes) return lane(ctx, ref)
    const { meta } = ctx === this.me ? this.spec : this.spec.handles[ctx.type]
    const listed = (local ? meta.local?.refs : meta.refs)?.[ref]
    const kept = local && (listed?.internal || ref === TASKS_TABLE)
    if (!listed || kept) throw CeroError.UNKNOWN('ref', ref)
    return local ? ctx.local[ref] : ctx[ref]
  }

  _crossing(out) {
    const line = out instanceof Lanes
    if (!line && !(out instanceof Context)) return out === undefined ? {} : { out }
    this.contexts.set(out.id, out)
    this.held.set(out.id, line ? 1 : (this.held.get(out.id) ?? 0) + 1)
    return line ? { line: out.id } : { context: { id: out.id, type: out.type } }
  }

  _release(handle) {
    const left = this.held.get(handle) - 1
    if (left > 0) return this.held.set(handle, left)
    if (this.held.delete(handle)) this.contexts.delete(handle)
  }

  async _letGo() {
    for (const stream of this.streams) stream.destroy()
    const held = [...this.held]
    this.held.clear()
    for (const [id, count] of held) {
      const ctx = this.contexts.get(id)
      this.contexts.delete(id)
      for (let i = 0; i < count; i++) await ctx.close()
    }
  }

  _watch(stream) {
    const { handle, ref, local, query } = stream.data
    this._follow(stream, this.streams)
    const start = () => {
      const asked = query?.length ? c.decode(c.any, query) : undefined
      const live = operators.watch(this._target(handle, ref, local), asked)
      let held = []
      live.on('data', (item) => {
        const rows = Array.isArray(item.data) ? item.data : null
        const { start, drop, rows: data } = rows ? changedPart(held, rows) : { rows: item.data }
        held = rows ?? []
        const frame = { data: c.encode(c.any, { ...item, data }), total: 0, size: 0, start, drop }
        if (stream.write(frame) !== false) return
        live.pause()
        stream.once('drain', () => live.resume())
      })
      live.once('error', (err) => fail(stream, err))
      live.once('close', () => stream.destroy())
      stream.on('close', () => live.destroy())
    }
    this._asked(start).catch((err) => fail(stream, err))
  }

  _link(stream) {
    this._follow(stream, this.streams)
    const onPairing = (request) => stream.write({ request })
    const linked = (identity) => {
      stream.write({ request: '', ...identity })
      stream.end()
    }
    const linking = this._asked(() =>
      this._as({ invite: stream.data.invite, onpairing: onPairing }, stream.data.from)
    )
    linking.then(linked, (err) => fail(stream, err))
  }

  _follow(stream, set) {
    set.add(stream)
    stream.on('error', () => {})
    stream.on('close', () => set.delete(stream))
    stream.writeStream.once('close', () => stream.destroy())
  }
}

function lane(line, name) {
  if (!(name in line.refs)) throw CeroError.UNKNOWN('ref', name)
  return { ctx: line, name, store: line }
}

function fail(stream, err) {
  stream.writeStream.destroy(err)
  stream.destroy()
}

/**
 * Construct a `Server`, wait for it to be ready, and return it.
 *
 * @param {import('streamx').Duplex} ipc
 * @param {Spec} spec
 * @param {ServerOpts} opts
 * @returns {Promise<Server>}
 */
async function serve(ipc, spec, opts) {
  const server = new Server(ipc, spec, opts)
  await server.ready()
  return server
}

export { serve, Server }
