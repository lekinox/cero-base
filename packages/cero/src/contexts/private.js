import path from 'path'
import c from 'compact-encoding'
import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import AbortController from 'bare-abort-controller'
import { Identity, Invite, Pairing, CeroError, onAbort } from '@cero-base/core'
import { epochEntries } from '@cero-base/core/database/encryption'
import { Device, refs } from '../lib/device.js'
import { ME, TASKS_TABLE, SUSPEND_HANDOFF, SWAP_NEXT } from '../lib/constants.js'
import { handoff } from '../lib/handoff.js'
import { touched } from '../lib/changes.js'
import { Tasks } from '../lib/tasks.js'
import { join, resume } from '../operators/join.js'
import { sweep } from '../operators/asks.js'
import { extensionsOf } from '../extensions/index.js'
import { get, set, del } from '../operators/crud.js'
import { Context } from './context.js'
import { SharedContexts } from './shared.js'
import { Sync } from '../lib/sync.js'

class PrivateContext extends Context {
  constructor(device, { invite, phrase } = {}) {
    if (phrase != null) Identity.toSeed(phrase)
    super(ME, { device }, device.options)
    this.local = device.local
    device.owner.own = (stream) => this.own(stream)
    this._options = { invite, phrase }
    this._kept = Promise.withResolvers()
    this._sync = new Sync(this)
    device.tasks = new Tasks({
      table: this.local[TASKS_TABLE],
      resolve: async (id) => {
        if (id === ME || id === this.id) return this
        const { data: listed } = await get(this.handles, id)
        return listed?.encryptionKey ? this.shared.open(listed.type, { id }) : null
      },
      release: (ctx) => ctx !== this && ctx.close(),
      onerror: device.options.onerror
    })
  }

  get _held() {
    return [...super._held, this.device.tasks]
  }

  sync(ctx) {
    return this._sync.run(ctx)
  }

  async _make() {
    const { invite, phrase } = this._options
    this._options = null
    const { device } = this
    await device.ready()
    this._hold({ entry: { me: this } })

    const joining = invite ?? (await get(this.local.joins, ME)).data?.invite
    if (joining) this._kept.resolve()
    const made = joining ? this._link(joining) : phrase ? this._recover(phrase) : this._create()
    const { identity, writer, key, epochs, setup } = await made
    this._kept.resolve()

    this._setup = setup
    this.id = identity.id
    await device.radio(writer)
    this._hold({ identity })
    this._pointer = pointerOf(device, identity)
    await this._pointer.ready()
    device.network.join(identity.topic)
    device.network.attach(this._pointer)
    const { pairingTimeout } = device.options
    const database = this._database(device, {
      spec: device.spec,
      writer,
      key: key ?? (setup === 'recover' ? await rootOf(this._pointer, pairingTimeout) : null),
      epochs,
      encryptionKey: identity.encryptionKey,
      pinned: true,
      root: true
    })
    const pair = new Devices({ mailbox: device.mailbox, db: database, identity })
    this._hold({ database, pair, shared: new SharedContexts(this, device.spec) })
    this._typeRefs()
  }

  _typeRefs() {
    for (const [type, { meta }] of Object.entries(this.device.spec.handles ?? {})) {
      for (const name of Object.keys(meta.refs)) this[type][name] ??= { ctx: this, type, name }
    }
  }

  _begin() {
    const setups = this.device.options.extensions.map(async (extension) => {
      this._stopWith(await extension.setup?.(this))
    })
    this._setups = Promise.allSettled(setups)
  }

  async _ready() {
    this.device.id = hid.encode(this.database.writerKey)
    await this.shared.serve()
    const sync = () => this.sync().catch((err) => this.closing || this.onerror(err))
    this._stopWith(touched(this.database, 'devices', sync))
    const follow = () =>
      this.topics.store.follow().catch((err) => this.closing || this.onerror(err))
    this._stopWith(touched(this.database, 'handles', follow))
    follow()
    const carry = () => resume(this).catch((err) => this.closing || this.onerror(err))
    this._stopWith(touched(this.database, 'handles', carry))
    carry()
    if (!this._setup) return
    const { name, isMobile, pairingTimeout: timeout } = this.device.options
    await this.database.bootstrap({ name, isMobile, recovering: this._setup !== 'create', timeout })
    if (this._setup === 'create' && this._pointer.length === 0) {
      const signer = await Identity.keyPair(this.identity.seed)
      await this._pointer.append(c.encode(c.fixed32, this.database.key), { keyPair: signer })
    }
  }

  async _finishSetup() {
    if (!this._setup) return
    await set(this.local.keypair, { setup: null })
    await del(this.local.joins, ME)
  }

  static async launch(dir, spec, { invite, phrase, signal, ...options } = {}) {
    options.extensions = extensionsOf(spec, options.extensions)
    const me = new PrivateContext(new Device(dir, spec, options), { invite, phrase })
    const unheard = onAbort(signal, () => me._abandon())
    await me.ready().finally(() => unheard?.())
    await me._finishSetup()
    await sweep(me).catch((err) => me.closing || me.onerror(err))
    const failed = (await me._setups).find((setup) => setup.status === 'rejected')
    if (!failed) return me
    await me.close()
    throw failed.reason
  }

  _handoff() {
    const databases = [this, ...this.shared.contexts].map((ctx) => ctx.database)
    return handoff(databases, SUSPEND_HANDOFF, (stop) => (this._letGo = stop))
  }

  resume() {
    this._letGo?.()
    return super.resume()
  }

  async _abandon() {
    await this._kept.promise
    const parts = [this.device, this._resources.database].filter(Boolean)
    return Promise.allSettled(parts.map((part) => part.close()))
  }

  async swap(change) {
    if ('phrase' in change) {
      const given = new Identity({ seed: Identity.toSeed(change.phrase) })
      await given.ready()
      if (given.id === this.identity.id) return this
    }
    while (this._swap) await this._swap.abort()
    if (this.closing) throw CeroError.CLOSED('swap')
    const { dir, spec, options } = this.device
    const stop = new AbortController()
    const done = Promise.withResolvers()
    const swap = (this._swap = { committing: false, abort: () => (stop.abort(), done.promise) })
    let lock = null
    try {
      lock = await this._stage({ ...options, ...change, signal: stop.signal })
      swap.committing = true
      await this.close()
      await Device.commit(dir)
      return await PrivateContext.launch(dir, spec, { ...options, lock })
    } finally {
      await lock?.close()
      if (this._swap === swap) this._swap = null
      done.resolve()
    }
  }

  async _stage(options) {
    const { dir, spec } = this.device
    const { signal } = options
    try {
      const incoming = await PrivateContext.launch(path.join(dir, SWAP_NEXT), spec, options)
      await incoming.close()
      const lock = await Device.lock(dir)
      if (!signal.aborted) return lock
      await lock.close()
      throw CeroError.CLOSED('swap')
    } catch (err) {
      await Device.sweep(dir)
      throw signal.aborted ? CeroError.CLOSED('swap') : err
    }
  }

  async _close() {
    if (this._swap && !this._swap.committing) await this._swap.abort()
    this._letGo?.()
    await Promise.resolve(this._turning).catch(() => {})
    if (this.suspended) await this.device.storage.resume().catch(this.onerror)
    try {
      await this.device.mailbox?.close()
      await this.device.network?.closePeering()
    } finally {
      await super._close()
    }
  }

  async _create() {
    const seed = (await get(this.local.master)).data?.seed ?? null
    const row = (await get(this.local.device)).data
    const words = this.device.options.phraseWords
    const identity = row ? Device.identity(row, seed) : new Identity({ seed, words })
    await identity.ready()
    if (!row) await this._keep(identity)
    return { identity, ...(await this._writer('create', !row && !seed)) }
  }

  async _recover(phrase) {
    const seed = Identity.toSeed(phrase)
    const { setup } = (await get(this.local.keypair)).data ?? {}
    if ((await get(this.local.device)).data && !setup) {
      const kept = (await get(this.local.master)).data?.seed
      if (!kept || !b4a.equals(kept, seed)) throw CeroError.INVALID('set up already')
      return this._create()
    }
    const identity = new Identity({ seed })
    await identity.ready()
    const writer = await this._writer('recover', setup === 'create')
    await this._keep(identity)
    return { identity, ...writer }
  }

  async _link(invite) {
    const id = await join(this, invite, ME)
    const { data: row } = await get(this.local.joins, id)
    const { encryptionKey, proof, key, epochs } = row
    const publicKey = Invite.parse(row.invite).data
    const device = Device.keyPair(row.device)
    const identity = new Identity({ publicKey, encryptionKey, device, proof })
    await identity.ready()
    const writer = Device.keyPair(row.secretKey)
    await set(this.local.device, Device.normalize(identity))
    await set(this.local.keypair, { ...writer, setup: 'link' })
    return { identity, writer, key, epochs: c.decode(epochEntries, epochs), setup: 'link' }
  }

  async _keep(identity) {
    await set(this.local.master, { seed: identity.seed })
    await set(this.local.device, Device.normalize(identity))
  }

  async _writer(setup, anew = false) {
    let { data: kept } = await get(this.local.keypair)
    if (!kept || anew) {
      kept = { ...Identity.randomKeyPair(), setup }
      await set(this.local.keypair, kept)
    }
    return { writer: Device.keyPair(kept.secretKey), setup: kept.setup }
  }
}

class Devices extends Pairing {
  constructor({ identity, ...opts }) {
    super(opts)
    this.identity = identity
    this.requests = refs(null, opts.db).requests
  }

  invite({ ttl = '2h' } = {}) {
    return super.invite({ role: 'owner', confirm: true, ttl, data: this.identity.publicKey })
  }

  async accept(id) {
    const { data: request } = await get(this.requests, id)
    if (!request) throw CeroError.UNKNOWN('request', id)
    return super.accept(id, { proof: this.identity.link(request.key) })
  }
}

function pointerOf({ storage }, identity) {
  const { store } = storage
  return store.get({
    manifest: { version: store.manifestVersion, signers: [{ publicKey: identity.publicKey }] }
  })
}

async function rootOf(pointer, timeout) {
  try {
    return c.decode(c.fixed32, await pointer.get(0, { timeout }))
  } catch {
    throw CeroError.TIMEOUT('no device of yours reached')
  }
}

export { PrivateContext }
