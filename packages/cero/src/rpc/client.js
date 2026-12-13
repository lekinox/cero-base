import c from 'compact-encoding'
import { RPCClient } from '@cero-base/core/rpc'
import { CeroError } from '@cero-base/core/errors'
import { isOptions, inTurn, onAbort } from '@cero-base/core/utils'
import { Media, bindings } from '../calls/media.js'
import { Lanes, media, muted } from '../calls/lanes.js'
import * as operators from '../operators/index.js'
import { Snapshots, replace } from '../lib/changes.js'
import { selector } from '../operators/open.js'
import { owners } from '../operators/leave.js'
import { credentials } from '../operators/switch.js'
import { t } from '../lib/spec.js'
import { RPC_VERBS, CLIENT } from '../lib/constants.js'

/**
 * @typedef {import('../lib/spec.js').Spec} Spec
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * @typedef {object} Messaging  The platform's messaging service, as `cero` takes it for push.
 * @property {(topic: string) => Promise<void>} subscribe
 * @property {(topic: string) => Promise<void>} unsubscribe
 * @property {(event: 'push', fn: (payload: Uint8Array) => void) => (() => void) | void} on
 */

/**
 * @typedef {object} ClientOpts
 * @property {(err: Error) => void} [onerror]  Where the worker's background errors go, the console without one.
 * @property {Messaging} [push]  The platform's messaging service, to follow the handles' push topics.
 * @property {string} [phrase]  On a worker whose store is new, it recovers the identity of this phrase, as `cero(dir, spec, { phrase })`.
 * @property {string} [invite]  On a worker whose store is new, it links to the identity of this device invite, as `cero(dir, spec, { invite })`.
 * @property {(id: string) => void} [onpairing]  With `invite`: the request's id as it is sent.
 * @property {import('../calls/media.js').Bindings} [webrtc]  The WebRTC a line's media runs on, `react-native-webrtc`; a window's own without it.
 */
class Client extends RPCClient {
  constructor(ipc, spec, { onerror = console.error, push = null, webrtc = null, ...how } = {}) {
    super({ ipc, spec })
    this.onerror = onerror
    this.push = push
    this.webrtc = webrtc
    this.how = how
    this.me = null
    this.lines = new Map()
  }

  async _open() {
    await super._open()
    await this._identifyWith(this.how)
    const woken = (payload) => wake(this.me, payload).catch(this.onerror)
    this._unheard = this.push?.on('push', woken)
    this._hear().catch((err) => err.code === 'CHANNEL_CLOSED' || this.onerror(err))
  }

  async _hear() {
    for await (const { message, code, stack, reason } of this.rpc.errors({})) {
      this.onerror(Object.assign(new Error(message), { code, stack, reason }))
    }
  }

  _identify({ id, deviceId, deviceName }) {
    const device = { id: deviceId, name: deviceName || null }
    this.me ??= this._context({ id }, this.spec.meta)
    this.me.id = id
    this.me.device = device
    owners.set(device, this.me)
    this.me.local ??= this._context({ id }, this.spec.meta.local, true)
    this.me.local.id = id
    if (!this.push) return
    this._following = inTurn(this._following, async () => {
      await this._unfollow?.()
      this._unfollow = follow(this.me, this.push, this.onerror)
    }).catch(this.onerror)
  }

  async _close() {
    this._unheard?.()
    await super._close()
  }

  _context({ id, type = null }, meta, local = false) {
    const ctx = Object.defineProperty({ id, type }, CLIENT, { value: this })
    for (const [name, { internal, kind }] of Object.entries(meta.refs)) {
      if (!(local && internal)) ctx[name] = { ctx, name, local, kind }
    }
    return ctx
  }

  ask(name, target, ...args) {
    const mine = HERE[name] ?? verbs[name]
    if (!mine) throw CeroError.INVALID(name + ' runs in the worker')
    return mine(target, ...args)
  }

  async verb(ctx, verb, args) {
    const asked = { handle: ctx.id, verb, args: c.encode(c.any, args) }
    const { out, context, line, denied } = c.decode(c.any, (await this.rpc.verb(asked)).data)
    if (denied !== undefined) throw CeroError.DENIED(denied)
    if (context) return this._context(context, this.spec.handles[context.type].meta)
    return line ?? out
  }

  async _identifyWith(opts, from) {
    credentials(opts, from != null)
    const { phrase, invite, onpairing } = opts
    if (invite == null) {
      this._identify(phrase ? await this.rpc.restore({ phrase, from }) : await this.rpc.init({}))
      return this.me
    }
    const wire = this.rpc.link({ invite, from })
    wire.on('data', ({ request, ...you }) => (request ? onpairing?.(request) : this._identify(you)))
    return new Promise((resolve, reject) => {
      wire.on('error', reject)
      wire.on('end', () => resolve(this.me))
    })
  }
}

function ask(verb) {
  return (target, ...args) => {
    const ctx = target.ctx ?? target
    const on = target.ctx ? [target.name, target.local] : [null, false]
    const said = args.slice(0, args.findLastIndex((arg) => arg !== undefined) + 1)
    return ctx[CLIENT].verb(ctx, verb, [...on, ...said.map(given)])
  }
}

function given(arg) {
  if (!isOptions(arg)) return arg
  return Object.fromEntries(Object.entries(arg).filter(([, value]) => value !== undefined))
}

const verbs = Object.fromEntries(RPC_VERBS.map((verb) => [verb, ask(verb)]))

class Line extends Lanes {
  constructor(client, id, stream) {
    super(id)
    Object.defineProperty(this, CLIENT, { value: client })
    this._bridge = { self: null, peers: [] }
    const report = (err) => this.closed || client.onerror(err)
    const webrtc = bindings(client.webrtc)
    const wired = {
      send: (id, port, data) => verbs.signal(this, id, port, data).catch(report),
      onchange: () => this._changed(),
      onerror: report,
      onlevel: (level) => verbs.level(this, level).catch(report)
    }
    this._media = webrtc ? new Media(webrtc, wired) : null
    this._media?.share(stream)
    const lanes = (self) => (this._bridge.self = self ?? null)
    const ports = (peers) => (this._bridge.peers = peers)
    const feeds = [
      ['peers', () => {}],
      ['_lanes', lanes],
      ...(this._media ? [['_ports', ports]] : [])
    ]
    this._feeds = feeds.map(([name, take]) => this._follow(name, take))
    this._feeds[0].on('close', () => this._shut())
  }

  _follow(name, take) {
    const feed = remote(this, name)
    feed.on('data', ({ data }) => {
      take(data)
      this._media?.update(this._bridge)
      this._changed()
    })
    feed.on('error', () => {})
    return feed
  }

  async get(name) {
    if (this.closed) return name === 'peers' ? { data: [], total: 0, size: 0 } : { data: null }
    const read = (name) => verbs.get({ ctx: this, name })
    if (name !== 'peers') return { data: (await read('_lanes')).data?.[name] ?? null }
    const none = { stream: null, screen: null }
    const held = (row) => ({ ...row, ...(this._media?.entry(row.id, row.sharing) ?? none) })
    const found = await read(name)
    return { ...found, data: found.data.map(held) }
  }

  close() {
    this._media?.close()
    return (this._released ??= verbs.close(this))
  }

  async finish() {
    if (this.closed) throw CeroError.CLOSED('Line')
    await verbs.end(this)
  }

  _flag(lane, on) {
    return verbs.lane(this, lane, on)
  }

  _shut() {
    this.close().catch(() => {})
    for (const feed of this._feeds) feed.destroy()
    this._ended()
    this[CLIENT].lines.delete(this.id)
  }
}

const HERE = {
  async dial(ctx, opts = {}) {
    if (!isOptions(opts)) throw CeroError.INVALID('dial options are an object')
    const { stream = null, ...rest } = opts
    if (stream != null) media(stream)
    const { lines } = ctx[CLIENT]
    const id = await verbs.dial(ctx, { ...rest, off: muted(stream) })
    if (!lines.has(id)) lines.set(id, new Line(ctx[CLIENT], id, stream))
    return lines.get(id)
  },

  close(ctx) {
    if (ctx instanceof Line) return ctx.close()
    return ctx.device ? ctx[CLIENT].close() : verbs.close(ctx)
  },

  async switch(me, opts) {
    if (!isOptions(opts) || me !== me[CLIENT].me) {
      throw CeroError.INVALID('switch takes me and options')
    }
    return me[CLIENT]._identifyWith(opts, me.device.id)
  },

  async open(ref, opts) {
    return verbs.open(ref, selector(opts))
  },

  async invite(ctx, opts) {
    if (opts !== undefined && !isOptions(opts)) throw CeroError.INVALID('invite options')
    const from = opts?.from?.id ?? opts?.from
    return verbs.invite(ctx, from === undefined ? opts : { ...opts, from })
  },

  get(target, ...args) {
    return target.store?.get(target.name) ?? verbs.get(target, ...args)
  },

  watch({ ctx, name, local, store }, query, { signal } = {}) {
    const stream = store
      ? ctx.own(localWatch(store.watch(name), query))
      : remote(ctx, name, local, query)
    const off = onAbort(signal, () => stream.destroy())
    if (off) stream.once('close', off)
    return stream
  }
}

function localWatch(source, query) {
  return query?.changes ? new Snapshots({ changes: true }).follow(source) : source
}

function remote(ctx, name, local = false, query) {
  const list = query && typeof query === 'object'
  const { changes, ...rows } = list ? query : {}
  const plain = list ? rows : query
  const asked = plain === undefined ? null : c.encode(c.any, plain)
  const wire = ctx[CLIENT].rpc.watch({ handle: ctx.id, ref: name, local, query: asked })
  let held = []
  const decode = ({ data, start, drop }) => {
    const item = c.decode(c.any, data)
    if (Array.isArray(item.data)) {
      held = replace(held, start, drop, item.data)
      item.data = held.slice()
    }
    return item
  }
  return new Snapshots({ changes }).follow(wire, decode, 'CHANNEL_CLOSED')
}

function follow(me, messaging, onerror) {
  const on = new Set()
  const stream = HERE.watch(me.topics)
  const run = async () => {
    for await (const { data } of stream) {
      const wanted = new Set(data.map((row) => row.id))
      for (const topic of [...wanted].filter((id) => !on.has(id))) {
        await messaging.subscribe(topic).then(() => on.add(topic), onerror)
      }
      for (const topic of [...on].filter((id) => !wanted.has(id))) {
        await messaging.unsubscribe(topic).then(() => on.delete(topic), onerror)
      }
    }
  }
  const done = run().catch(onerror)
  return async () => {
    stream.destroy()
    await done
    for (const topic of on) await messaging.unsubscribe(topic).catch(onerror)
  }
}

async function wake(me, payload) {
  if ((await verbs.get(me.status)).data.suspended) return
  const hit = await verbs.verify(me, payload)
  if (!hit?.newer) return
  const ctx = await verbs.open(me[hit.type], { id: hit.id })
  await verbs.activate(ctx).finally(() => verbs.close(ctx))
}

/**
 * You in a UI, over a pipe to the worker where Cero runs: the verbs take it as they take `me` there.
 *
 * @param {import('streamx').Duplex} ipc
 * @param {Spec} spec
 * @param {ClientOpts} [opts]
 * @returns {Promise<import('../lib/types.js').Root>}
 */
async function launch(ipc, spec, opts) {
  const client = new Client(ipc, spec, opts)
  await client.ready()
  return client.me
}

const { hook, transact, receive, ...shared } = operators
const cero = Object.assign(launch, shared, { t })

export const { put, set, get, del, watch, call, supports, open, close, suspend, resume } = shared
export const { invite, accept, deny, revoke, cancel, leave, rotate, reveal, activate } = shared
export const { discover, calls, send, erase } = shared
const change = shared.switch
export { change as switch, cero, Client, t }
