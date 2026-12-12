import c from 'compact-encoding'
import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import { Identity, Invite, CeroError } from '@cero-base/core'
import { epochEntries } from '@cero-base/core/database/encryption'
import { Device } from '../lib/device.js'
import { touched } from '../lib/changes.js'
import { get, put, set, del } from '../operators/crud.js'
import { create } from '../operators/create.js'
import { join } from '../operators/join.js'
import { cancelAsk } from '../operators/asks.js'
import { Members, promised } from '../lib/members.js'
import { Context } from './context.js'
import { JOIN_WAIT, REFUSALS, waits } from '../lib/constants.js'
import { within, until } from '../lib/wait.js'

class SharedContext extends Context {
  constructor(me, { type, spec, id = null, writer = null, encryptionKey = null }) {
    super(id, { identity: me.identity, entry: { me } }, { onerror: me.onerror })
    this.type = type
    this._options = { me, spec, writer, encryptionKey }
    this._users = 0
  }

  close({ all = false, idle = true } = {}) {
    if (all || this.closing) return super.close()
    if (this._users === 0 || --this._users > 0) return Promise.resolve()
    this._disown()
    return idle ? this.entry.me.shared._letGo(this) : super.close()
  }

  _close() {
    return super._close().finally(() => this.entry.me.shared._forget(this))
  }

  async _make() {
    const { type } = this
    const { me, spec } = this._options
    let { writer, encryptionKey } = this._options
    let key = null
    let epochs = null

    if (this.id) {
      const { data: row } = await get(me.handles, this.id)
      if (!row?.encryptionKey) throw CeroError.UNKNOWN('shared context', this.id)
      if (row.type !== type) throw CeroError.INVALID('not a ' + type)
      this.name = row.name ?? null
      this._joining = row.state === 'joining'
      ;({ key, encryptionKey } = row)
      if (row.epochs) epochs = c.decode(epochEntries, row.epochs)
      const keys = me.local['handle-keypairs']
      const fresh = { ...Identity.randomKeyPair(), id: this.id }
      const kept = (await get(keys, this.id)).data ?? (await put(keys, fresh)).data
      writer = Device.keyPair(kept.secretKey)
    }

    const namespace = 'cero/handle/' + type + '/' + hid.encode(writer.publicKey)
    const keys = { key, encryptionKey, epochs, parent: me.database, push: true }
    const database = this._database(me.device, { spec, writer, namespace, ...keys })
    this._hold({ database, pair: new Members(this, { mailbox: me.device.mailbox, db: database }) })
  }

  _begin() {
    this._stopWith(carry(this))
    this._stopWith(trackRemoved(this))
    this._stopWith(this.entry.me.shared._began(this))
  }

  _ready() {
    this.id ??= hid.encode(this.database.key)
    this._stopWith(this.pair.takeInvites())
  }

  async _seat(served = 0) {
    const { database } = this
    if (this._joining && !database.writable) await this._carry()
    else if (!database.writable && database.length === 0) await this._claim(served)
    await this.entry.me.sync(this)
  }

  _track() {
    this._stopWith(this.entry.me.topics.store.track(this))
  }

  async _claim(served) {
    const { database } = this
    const peopled = async () => (await get(this.members, { limit: 1 })).data.length > 0
    if (served) await within(until([database], peopled, this.signal), served, 'nobody serves it')
    await database.claim({ own: true })
  }

  _arrive() {
    if (this._arrived) return
    this._arrived = this._arriving = true
    const { extensions } = this.entry.me.device.options
    for (const extension of extensions) this._stopWith(extension.open?.(this))
    this._arriving = false
  }

  async _carry() {
    try {
      await this.database.claim({ own: true, timeout: waits.carry })
    } catch (err) {
      if (err.code !== 'TIMEOUT') throw err
      await this.database.claim({ timeout: 0 })
    }
  }

  async _standBeside() {
    const { me } = this.entry
    if (!this._joining || !(await promised(this, me.identity.id))) return false
    await put(me.local['handle-keypairs'], { ...Identity.randomKeyPair(), id: this.id })
    return true
  }
}

class Reader extends Context {
  constructor(me, spec, { key, encryptionKey, epochs }) {
    super(hid.encode(key), { identity: me.identity, entry: { me } }, { onerror: me.onerror })
    const writer = Identity.randomKeyPair()
    const namespace = 'cero/read/' + hid.encode(writer.publicKey)
    const keys = { key, encryptionKey, epochs }
    this._hold({ database: this._database(me.device, { spec, writer, namespace, ...keys }) })
  }
}

async function markRemoved(ctx, out = false) {
  const { me } = ctx.entry
  const { data: listed } = await get(me.handles, ctx.id)
  if (!listed || !['in', 'leaving'].includes(listed.state ?? 'in')) return
  const removal = await ctx.database.removal(ctx.identity.id)
  const refusal = removal ? null : await refused(ctx)
  if (!removal && !refusal && !out) return
  const why = { by: removal?.by ?? null, reason: refusal?.reason ?? null }
  const ended = { id: ctx.id, state: 'removed', ...why, encryptionKey: null, epochs: null }
  await set(me.handles, ended, { upsert: false })
}

async function refused(ctx) {
  const { database } = ctx
  if ((await get(ctx.members, ctx.identity.id)).data) return null
  const refusals = `@${database.ns}/${REFUSALS}`
  return database.view.get(refusals, { id: hid.encode(database.writerKey) })
}

function trackRemoved(ctx) {
  const check = () => markRemoved(ctx).catch((err) => ctx.closing || ctx.onerror(err))
  const offs = ['members', REFUSALS].map((name) => touched(ctx.database, name, check))
  return () => offs.forEach((off) => off())
}

function left(me, id) {
  return new Promise((resolve, reject) => {
    const check = async () => {
      if ((await get(me.handles, id)).data?.state === 'leaving') return
      off()
      resolve()
    }
    const off = touched(me.database, 'handles', () => check().catch(reject))
    me.signal.addEventListener('abort', () => reject(CeroError.CLOSED('shared context')))
    check().catch(reject)
  })
}

function answering(ctx) {
  const release = (on) => {
    if (on) return
    ctx.pair.off('serving', release)
    ctx.close().catch(ctx.onerror)
  }
  ctx.pair.on('serving', release)
  release(ctx.pair.serving)
}

function carry(ctx) {
  const { me } = ctx.entry
  const save = async () => {
    const epochs = c.encode(epochEntries, ctx.database.keyring.all())
    const { data: row } = await get(me.handles, ctx.id)
    if (!row || b4a.equals(row.epochs || b4a.alloc(0), epochs)) return
    if (!(await me.database.rotated())) return
    await set(me.handles, { id: row.id, epochs })
  }
  const learn = async () => {
    const { data: row } = await get(me.handles, ctx.id)
    if (row?.epochs) await ctx.database.learn(c.decode(epochEntries, row.epochs))
  }
  const quiet = (err) => err.code === 'CLOSED' || ctx.onerror(err)
  const onepoch = () => save().catch(quiet)
  const databases = [ctx.database, me.database]
  databases.forEach((database) => database.on('epoch', onepoch))
  const unlearn = touched(me.database, 'handles', () => learn().catch(quiet))
  return () => databases.forEach((database) => database.off('epoch', onepoch)) || unlearn()
}

class SharedContexts {
  constructor(me, spec) {
    this.me = me
    this.spec = spec
    this._contexts = new Map()
    this._idle = new Set()
    this._live = new Map()
    this._each = new Set()
  }

  get live() {
    return [...this._live.keys()]
  }

  each(type, fn) {
    const offs = new Set()
    const on = (context, ends) => {
      if (context.type !== type) return
      const off = fn(context)
      offs.add(off)
      ends.push(() => offs.delete(off) && off())
    }
    this._each.add(on)
    for (const [context, ends] of this._live) on(context, ends)
    return () => {
      this._each.delete(on)
      for (const off of offs) off()
      offs.clear()
    }
  }

  _began(context) {
    const ends = []
    this._live.set(context, ends)
    for (const on of this._each) on(context, ends)
    return () => {
      this._live.delete(context)
      for (const end of ends) end()
    }
  }

  get contexts() {
    return [...this._contexts.values()].filter((context) => context instanceof SharedContext)
  }

  async serve() {
    const { me } = this
    const serve = async ({ id, type }) => {
      try {
        answering(await this.open(type, { id }))
      } catch (err) {
        if (err.code === 'UNKNOWN') await del(me.local.serving, id)
        else if (err.code !== 'CLOSED') throw err
      }
    }
    const report = (err) => me.closing || me.onerror(err)
    for (const row of (await get(me.local.serving)).data) serve(row).catch(report)
  }

  async enter(type, { invite, timeout = JOIN_WAIT, ...opts }) {
    const { me } = this
    let { id } = opts
    if (invite) {
      id = hid.encode(Invite.parse(invite).key)
      await left(me, id)
      const { data: row } = await get(me.handles, id)
      const seated = row?.state === 'in' && (await this._seated(type, id))
      const older = row?.state === 'asking' && row.invite !== invite
      if (older && !(await get(me.local.joins, id)).data?.key) await cancelAsk(me, invite)
      if (!seated) await this._join(type, invite, timeout)
    } else if (!id) {
      const { secretKey } = Identity.randomKeyPair()
      const key = Identity.randomBytes(32)
      id = await create(me, type, opts.name ?? null, secretKey, key)
    }
    return this.open(type, { ...opts, id })
  }

  async _join(type, invite, timeout) {
    const { tasks } = this.me.device
    const joining = join(this.me, invite, type)
    joining.catch(() => {})
    try {
      await within(joining, timeout, 'join')
    } catch (err) {
      tasks.unheard(tasks.operations.join, ([given]) => given === invite)
      throw err
    }
  }

  async _seated(type, id) {
    const held = await this.open(type, { id })
    try {
      const { data: you } = await get(held.members, this.me.identity.id)
      const { data: seat } = await get(held.devices, hid.encode(held.database.writerKey))
      if (you && (seat || you.role === 'reader')) return true
      if (you) throw CeroError.DENIED('removed')
      await markRemoved(held)
      return false
    } finally {
      await held.close()
    }
  }

  async open(type, opts = {}) {
    const context = await this.hold(type, opts)
    context._arrive()
    return context
  }

  cancel(invite) {
    return cancelAsk(this.me, invite)
  }

  arrive(context) {
    context._arrive()
  }

  read(type, keys) {
    return new Reader(this.me, this.spec.handles[type], keys)
  }

  markRemoved(context, out) {
    return markRemoved(context, out)
  }

  async hold(type, opts = {}) {
    if (this.me.closing) throw CeroError.CLOSED('shared context')
    const spec = this.spec.handles?.[type]
    if (!spec) throw CeroError.UNKNOWN('type', type)
    if (opts.id && this._contexts.has(opts.id)) {
      const context = await this._contexts.get(opts.id)
      if (context.type !== type) throw CeroError.INVALID('not a ' + type)
      if (context.closing) return context.closing.catch(() => {}).then(() => this.hold(type, opts))
      context._users++
      this._idle.delete(context)
      return context
    }

    const opening = this._opening(type, spec, opts)
    if (opts.id) this._contexts.set(opts.id, opening)
    return opening
  }

  async _opening(type, spec, opts, again = true) {
    const context = new SharedContext(this.me, { ...opts, type, spec })
    try {
      await context.ready()
      if (opts.id) await context._seat(opts.served)
      context._track()
    } catch (err) {
      const turned = again && err.code === 'DENIED'
      const beside = turned && (await context._standBeside().catch(() => false))
      await context.close({ all: true }).catch(() => {})
      if (beside) return this._opening(type, spec, opts, false)
      this._contexts.delete(opts.id)
      throw err
    }
    context._users = 1
    this._contexts.set(context.id, context)
    return context
  }

  async shut(id) {
    const open = [...this._live.keys()].filter((context) => context.id === id)
    await Promise.all(open.map((context) => context.close({ all: true })))
  }

  _forget(context) {
    if (this._contexts.get(context.id) === context) this._contexts.delete(context.id)
    this._idle.delete(context)
  }

  _letGo(context) {
    const { maxIdleOpen, onerror } = this.me.device.options
    this._idle.add(context)
    if (this._idle.size <= maxIdleOpen) return Promise.resolve()
    const [oldest] = this._idle
    this._idle.delete(oldest)
    if (oldest === context) return context.close({ all: true })
    oldest.close({ all: true }).catch(onerror)
    return Promise.resolve()
  }

  async close() {
    for (const context of this._live.keys()) {
      if (this._contexts.get(context.id) !== context) context.close({ all: true }).catch(() => {})
    }
    const closing = [...this._contexts.values()].map(async (opening) => {
      const context = await Promise.resolve(opening).catch(() => null)
      if (context?.closing) return context.closing.catch(() => {})
      await context?.close({ all: true })
    })
    await Promise.all(closing)
  }
}

export { SharedContext, SharedContexts }
