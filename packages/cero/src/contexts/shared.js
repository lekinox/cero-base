import c from 'compact-encoding'
import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import { Identity, Invite, CeroError } from '@cero-base/core'
import { epochEntries } from '@cero-base/core/database/encryption'
import { Device } from '../lib/device.js'
import { get, put, set, del } from '../operators/crud.js'
import { create } from '../operators/create.js'
import { join } from '../operators/join.js'
import { cancelAsk } from '../operators/asks.js'
import { Members } from '../lib/members.js'
import { promised } from '../lib/passes.js'
import { Context } from './context.js'
import { STATUS, JOIN_WAIT, REFUSALS, WAITS } from '../lib/constants.js'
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
    const { type, id } = this
    let { me, spec, writer, encryptionKey } = this._options
    let key = null
    let epochs = null

    if (id) {
      const { data: row } = await get(me.handles, id)
      if (!row?.encryptionKey) throw CeroError.UNKNOWN('shared context', id)
      if (row.type !== type) throw CeroError.INVALID('not a ' + type)
      this.name = row.name ?? null
      this._joining = row.status === STATUS.JOINING
      ;({ key, encryptionKey } = row)
      if (row.epochs) epochs = c.decode(epochEntries, row.epochs)
      const keys = me.local['handle-keypairs']
      const kept =
        (await get(keys, id)).data ?? (await put(keys, { ...Identity.randomKeyPair(), id })).data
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
    this._stopWith(() => this.entry.me.topics.store.seal(this))
    this._stopWith(this.pair.takeInvites())
  }

  _arrive() {
    const { me } = this.entry
    if (!this._arrived) {
      this._stopWith(me.topics.store.track(this))
      this._stopWith(me.nearby.store.track(this))
      this._arrived = this._extend(me.device.options.extensions)
    }
    return this._arrived
  }

  async _seat(served = 0) {
    const { database } = this
    if (this._joining && !database.writable) await this._carry()
    else if (!database.writable && database.length === 0) await this._claim(served)
    await this.entry.me.sync(this)
  }

  async _claim(served) {
    const { database } = this
    // the bound lets the limit reach storage: without one every member is read to sort them
    const peopled = async () => (await get(this.members, { gte: '', limit: 1 })).data.length > 0
    if (served) await within(until([database], peopled, this.signal), served, 'nobody serves it')
    await database.claim({ own: true })
  }

  async _carry() {
    try {
      await this.database.claim({ own: true, timeout: WAITS.carry })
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
    const opts = { spec, writer, namespace: 'cero/read/' + hid.encode(writer.publicKey) }
    this._hold({ database: this._database(me.device, { ...opts, key, encryptionKey, epochs }) })
    this._stopWith(me.shared._began(this))
  }
}

async function markRemoved(ctx, out = false) {
  const { me } = ctx.entry
  const { data: listed } = await get(me.handles, ctx.id)
  if (!listed || ![STATUS.IN, STATUS.LEAVING].includes(listed.status)) return
  const member = await ctx.database.getMember(ctx.identity.id)
  const removal = member?.status === 'removed' ? member : null
  const refusal = member?.status === 'member' || removal ? null : await refused(ctx)
  if (!removal && !refusal && !out) return
  const why = { removedBy: removal?.by ?? null, reason: refusal?.reason ?? null }
  const ended = { id: ctx.id, status: STATUS.REMOVED, ...why, encryptionKey: null, epochs: null }
  await set(me.handles, ended, { upsert: false })
}

async function refused(ctx) {
  const { database } = ctx
  const refusals = `@${database.ns}/${REFUSALS}`
  return database.view.get(refusals, { id: hid.encode(database.writerKey) })
}

function trackRemoved(ctx) {
  const check = () => markRemoved(ctx).catch((err) => !ctx.closing && ctx.onerror(err))
  const offs = ['members', REFUSALS].map((name) => ctx.database.onUpdate(name, check))
  return () => offs.forEach((off) => off())
}

async function left(me, id) {
  const gone = async () => (await get(me.handles, id)).data?.status !== STATUS.LEAVING
  await until([me.database], gone, me.signal)
  if (me.signal.aborted) throw CeroError.CLOSED('shared context')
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
    if (!row || b4a.equals(row.epochs || c.encode(epochEntries, []), epochs)) return
    if (await me.database.hasRotated()) await set(me.handles, { id: row.id, epochs })
  }
  const learn = async () => {
    await ctx.database.ready()
    const { data: row } = await get(me.handles, ctx.id)
    if (row?.epochs && !ctx.closing) await ctx.database.learn(c.decode(epochEntries, row.epochs))
  }
  const quiet = (err) => err.code === 'CLOSED' || ctx.onerror(err)
  const onEpoch = () => save().catch(quiet)
  const databases = [ctx.database, me.database]
  databases.forEach((database) => database.on('epoch', onEpoch))
  const unlearn = me.database.onUpdate('handles', () => learn().catch(quiet))
  // a key the last run closed on before it was saved fires no event again
  learn().then(save).catch(quiet)
  return () => databases.forEach((database) => database.off('epoch', onEpoch)) || unlearn()
}

class SharedContexts {
  constructor(me, spec) {
    this.me = me
    this.spec = spec
    this._contexts = new Map()
    this._idle = new Set()
    this._active = new Map()
    this._each = new Set()
  }

  get live() {
    return [...this._active.keys()].filter((context) => context instanceof SharedContext)
  }

  each(type, fn, { readers = false } = {}) {
    const offs = new Set()
    const on = (context, ends) => {
      if (context.database.meta.type !== type || (!readers && context instanceof Reader)) return
      const off = fn(context)
      offs.add(off)
      ends.push(() => offs.delete(off) && off())
    }
    this._each.add(on)
    for (const [context, ends] of this._active) on(context, ends)
    return () => {
      this._each.delete(on)
      for (const off of offs) off()
      offs.clear()
    }
  }

  _began(context) {
    const ends = []
    this._active.set(context, ends)
    for (const on of this._each) on(context, ends)
    return () => {
      this._active.delete(context)
      for (const end of ends) end()
    }
  }

  get contexts() {
    return [...this._contexts.values()].filter((context) => context instanceof SharedContext)
  }

  /** @param {string} id @returns {SharedContext | null} */
  byId(id) {
    const ctx = this._contexts.get(id)
    return ctx instanceof SharedContext ? ctx : null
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
    const report = (err) => !me.closing && me.onerror(err)
    for (const row of (await get(me.local.serving)).data) serve(row).catch(report)
  }

  async enter(type, { invite, timeout = JOIN_WAIT, ...opts }) {
    const { me } = this
    let { id } = opts
    if (invite) {
      id = hid.encode(Invite.parse(invite).key)
      await left(me, id)
      const { data: row } = await get(me.handles, id)
      const seated = row?.status === STATUS.IN && (await this._seated(type, id))
      const older = row?.status === STATUS.ASKING && row.invite !== invite
      if (older && !(await get(me.local.joins, id)).data?.key) await cancelAsk(me, invite)
      if (!seated) await this._join(type, invite, timeout)
    } else if (!id) {
      const { secretKey } = Identity.randomKeyPair()
      id = await create(me, type, opts.name ?? null, secretKey, Identity.randomBytes(32))
    }
    return this.open(type, { ...opts, id })
  }

  async _join(type, invite, timeout) {
    const { tasks } = this.me.device
    try {
      await within(join(this.me, invite, type), timeout, 'join')
    } catch (err) {
      tasks.unheard(tasks.operations.join, ([given]) => given === invite)
      throw err
    }
  }

  async _seated(type, id) {
    const held = await this.open(type, { id })
    try {
      const { data: you } = await get(held.members, this.me.identity.id)
      if (you?.status !== STATUS.IN) {
        await markRemoved(held)
        return false
      }
      const { data: seat } = await get(held.devices, hid.encode(held.database.writerKey))
      if (seat || you.role === 'reader') return true
      throw CeroError.DENIED('removed')
    } finally {
      await held.close()
    }
  }

  async open(type, opts = {}) {
    return this.arrive(await this.hold(type, opts))
  }

  arrive(context) {
    return context._arrive()
  }

  cancel(invite) {
    return cancelAsk(this.me, invite)
  }

  read(type, keys) {
    return new Reader(this.me, this.spec.handles[type], keys)
  }

  markRemoved = markRemoved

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
      // A join cancelled while loading keys may share this open with an admitted device.
      if (context._joining && opts.signal?.aborted) throw CeroError.CANCELLED()
      if (opts.id) await context._seat(opts.served)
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
    const open = this.live.filter((context) => context.id === id)
    await Promise.all(open.map((context) => context.close({ all: true })))
  }

  _forget(context) {
    if (this._contexts.get(context.id) === context) this._contexts.delete(context.id)
    this._idle.delete(context)
  }

  _letGo(context) {
    const { handles, onerror } = this.me.device.options
    this._idle.add(context)
    if (this._idle.size <= handles.idle) return Promise.resolve()
    const [oldest] = this._idle
    this._idle.delete(oldest)
    if (oldest === context) return context.close({ all: true })
    oldest.close({ all: true }).catch(onerror)
    return Promise.resolve()
  }

  async close() {
    for (const context of this.live) {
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
