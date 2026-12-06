import AbortController from 'bare-abort-controller'
import b4a from 'b4a'
import c from 'compact-encoding'
import ReadyResource from 'ready-resource'
import safetyCatch from 'safety-catch'
import Suspendify from 'suspendify'

import { Identity } from '@cero-base/core/identity'
import { Database } from '@cero-base/core/database'
import { blobEpochKey, epochEntries } from '@cero-base/core/database/encryption'
import { Pairing, Pass } from '@cero-base/core/pairing'
import { read } from '../push/index.js'
import { Invite } from '@cero-base/core/invite'
import { Mailbox } from '@cero-base/core/mailbox'
import { seal, unseal, decodeAddress } from '../lib/mail.js'
import hid from 'hypercore-id-encoding'
import { filter, can, WRITE } from '@cero-base/core/utils'
import { CeroError } from '@cero-base/core/errors'
import { Blobs } from '@cero-base/core/blobs'
import { FileServer } from '@cero-base/core/blobs/server'

import { HANDOFF, KEEP_OPEN, NS, OPENS, TIMEOUT } from '../lib/constants.js'

import { Ref } from '../lib/refs.js'
import { files } from './files.js'
import { topics } from './topics.js'
import { status, handoff } from './status.js'
import { join, keys, pickHandle } from './join.js'
import { invites, promised, randomNs } from './invites.js'
import { removals } from './removals.js'
import { children } from './children.js'
import { members, turned } from './members.js'
import { turns, follow } from './closed.js'
import { extensionsOf } from '../extensions/index.js'

export { Ref } from '../lib/refs.js'

// `close`: how long one step of a close may run before onerror hears its name; the close waits for it all
// the same. `carry`: how long a device leaves a promise to the device of hers it was made for
export const durations = { close: 10000, carry: TIMEOUT }

/**
 * @typedef {import('@cero-base/core/network').Network} Network
 * @typedef {import('../local/index.js').Local} Local
 * @typedef {import('../lib/spec.js').Spec} Spec
 * @typedef {import('@cero-base/core/identity').KeyPair} KeyPair
 *
 * @typedef {object} HandleOpts
 * @property {Handle} [parent]                 Parent handle when this is a child slot.
 * @property {Identity} [identity]             Long-lived user identity. Inherited from `parent` if omitted.
 * @property {Network} [network]               Shared swarm. Inherited from `parent` if omitted.
 * @property {import('corestore')} [store]    Pre-existing Corestore. Falls back to `parent.store.store`.
 * @property {Spec} [spec]                     Built cero spec.
 * @property {Local} [local]                   Root only, and required there: the device store for handle keypairs and mail.
 * @property {Mailbox} [mailbox]               Root only: the device's mailbox, its boxes in `local`, open before the network.
 * @property {import('hypercore-storage')} [storage]  Owned HypercoreStorage to close on shutdown.
 * @property {{ destroy(): Promise<void> }} [discovery]  Owned identity discovery to destroy on shutdown.
 * @property {string} [dir]                    Data directory (root handles only).
 * @property {import('../index.js').CeroOpts} [opts]  Pass-through cero(...) options.
 * @property {Uint8Array} [key]                Existing database key.
 * @property {Uint8Array} [encryptionKey]      Existing encryption key.
 * @property {Array<{ epoch: number, entropy: Uint8Array }>} [epochs]  Rotation epochs delivered at join.
 * @property {string} [namespace]              Corestore namespace.
 * @property {KeyPair} [keyPair]               Writer keypair.
 * @property {import('../lib/bluetooth.js').Bluetooth | null} [bluetooth]  Root only: the radio, up before the root opens.
 * @property {{ name?: string | null, isMobile?: boolean, recovering?: boolean, timeout?: number } | null} [bootstrap]  Root only: provision this device as it opens, its genesis or its recovery.
 *
 * @typedef {object} CreateChildOpts
 * @property {string | null} [name]
 *
 * @typedef {object} JoinChildOpts
 * @property {number} [timeout]
 *
 * @typedef {object} HandleExtra
 * @property {string | null} [name]                       Display name; set on child handles by the owner flow.
 * @property {import('../lib/refs.js').Ref} [profile]    `profile` ref, attached dynamically when the schema declares one.
 * @property {import('../lib/refs.js').Ref} [members]    `members` ref, attached dynamically when the schema declares one.
 *
 * @typedef {Handle & HandleExtra} Child  A child handle plus its dynamically-attached refs.
 *
 * @typedef {Handle & Record<string, import('../lib/refs.js').Ref>} Context  The root or an opened handle, with its refs (`me.profile`, `room.messages`).
 */

/**
 * A cero handle — a single writable database session attached to a swarm.
 */
export class Handle extends ReadyResource {
  /** @param {HandleOpts} [opts] */
  constructor(opts = {}) {
    super()

    const { parent = null } = opts
    const identity = opts.identity || parent?.identity
    const network = opts.network || parent?.network
    const store = opts.store || parent?.store?.store
    const spec = opts.spec

    if (!identity) throw CeroError.REQUIRED('identity')
    if (!network) throw CeroError.REQUIRED('network')
    if (!store) throw CeroError.REQUIRED('store')
    if (!spec) throw CeroError.REQUIRED('spec')
    if (!parent && !opts.local) throw CeroError.REQUIRED('local')

    /** @type {Identity} */
    this.identity = identity
    /** @type {Network} */
    this.network = network
    this.spec = spec
    this.parent = parent

    this.local = opts.local || null
    // one per device: the root's
    /** @type {Mailbox} */
    this.mailbox = parent ? parent.root.mailbox : opts.mailbox
    /** @private */
    this._storage = opts.storage || null
    /** @private */
    this._discovery = opts.discovery || null
    /** @private */
    this._dir = opts.dir || null
    /** @private */
    this._opts = opts.opts || {}
    /** @type {import('../extensions/index.js').Extension[]} */
    this.extensions = parent?.extensions || extensionsOf(spec, this._opts.extensions)
    // one for the app: what a handle does on its own reaches the root's
    /** @private */
    this._onerror = parent ? parent._onerror : this._opts.onerror || ((err) => console.error(err))
    /** @type {Set<Handle> | null} */
    this.children = parent ? null : new Set()
    // children still opening, not adopted yet: a close must close them too
    /** @private */
    this._pending = parent ? null : new Set()
    // children closing on their own: a close waits for them, they still read its stores
    /** @private */
    this._ending = parent ? null : new Set()
    /** @private */
    this._typeHooks = parent ? null : new Set()
    /** @private */
    this._loading = parent ? null : new Map()
    /** @private */
    this._joining = parent ? null : new Map() // handle id → its join in flight
    /** @private */
    this._taking = parent ? null : new Set() // the requests being taken back, by writer
    /** @private */
    this._looks = parent ? null : new Map() // room open here → its reads of its passes, and the look at each room they name
    /** @private */
    this._coreKeys = parent ? null : new Map()
    /** @private */
    this._offJoins = null
    /** @private */
    this._departing = parent ? null : new Map()
    /** @private */
    this._leaving = parent ? null : new Map()
    /** @private */
    this._fileServer = null
    /** @private */
    this._blobs = null
    /** @private */
    this._epochBlobs = null
    // what lets a suspend still waiting on its handoff go, while one waits
    /** @private */
    this._letGo = null
    // root only, serializes suspend/resume and converges rapid bounces
    /** @private */
    this._sus = parent
      ? null
      : new Suspendify({
          // a write no peer took is out of every other device's reach while this one sleeps: they
          // know its length and none can fetch it. A resume meanwhile leaves the network up
          presuspend: () =>
            handoff([this, ...this.children], HANDOFF, (stop) => (this._letGo = stop)).catch(
              this._onerror
            ),
          suspend: () => this._sleep(),
          resume: () => this._wake()
        })
    // what its holders tied to it, a watch: gone with the last of them
    /** @private */
    this._owned = new Set()
    // what follows it for as long as it is open, an extension's watch
    /** @private */
    this._kept = new Set()
    /** @private */
    this._arriving = false
    // a child's holders: open hands every caller on this device the same handle, so each close lets one go and the
    // last one leaves it idle
    /** @private */
    this._refs = 0
    // a child's compare with the root's device keys, the next one behind it
    /** @private */
    this._pruning = null
    // the children nobody holds, the least recently used first
    /** @private */
    this._idle = parent ? null : new Set()
    // the closed rooms a pass is telling, by id: an open of one waits for it to close
    /** @private */
    this._tellings = parent ? null : new Map()
    // the closed rooms no peer served when a pass reached them, by id, and the turns telling them
    /** @private */
    this._waiting = parent ? null : new Map()
    /** @private */
    this._waiters = 0
    // the rooms closed here another device wrote in, by id, opened a few at a time until they applied it
    /** @private */
    this._opens = parent ? null : turns(OPENS)
    /** @private */
    this._telling = null
    // what an extension tells the rooms closed here, through the same pass: `stamp` names it,
    // `tell` writes it into a room opened for it
    /** @private @type {Array<{ stamp: () => Promise<string | null>, tell: (child: Handle) => Promise<void> }> | null} */
    this._tellers = parent ? null : []
    /** @private */
    this._retell = false
    // what an extension reads off a room opened for what another device wrote there, onto the room's row
    /** @private @type {Array<(child: Handle) => Promise<void>> | null} */
    this._readers = parent ? null : []
    // the device's calls, when the calls() extension runs
    /** @private @type {import('../extensions/calls.js').Calls | null} */
    this._calls = null

    this.store = new Database({
      store: store,
      identity,
      network,
      spec,
      key: opts.key,
      // the root stays seed-derived: a phrase recovers it, nothing delivers it
      encryptionKey: parent ? opts.encryptionKey : identity.encryptionKey,
      epochs: opts.epochs,
      namespace: opts.namespace,
      keyPair: opts.keyPair,
      pinned: !parent,
      root: !parent,
      // the root has no topic to push to
      push: !!parent,
      // the root says which of this identity's devices are removed: behind there, behind here
      parent: parent?.root.store,
      onerror: this._onerror
    })
    /** @private */
    this._pair = null
    /** @private */
    this._boot = opts.bootstrap || null
    /** @private */
    this._bluetooth = opts.bluetooth || null
    // refs before the open, so a hook can attach before any op applies
    Ref.attach(this, this.store.refs, this.spec.handles)
    /** @private */
    this._live = {
      status: { get: () => this._status(), watch: (fn) => this._onStatus(fn) },
      ...(!this.parent && {
        nearby: { get: () => this._peers(), watch: (fn) => this._onRadio(fn) },
        topics: { get: (q) => this._topics(q), watch: (fn) => this._onTopics(fn) }
      })
    }
  }

  /**
   * An `AbortSignal` that fires when this handle closes.
   *
   * @returns {AbortSignal}
   */
  get signal() {
    if (!this._ac) {
      /** @private */
      this._ac = new AbortController()
      if (this.closed) this._ac.abort()
      else this._onclose(() => this._ac.abort())
    }
    return this._ac.signal
  }

  /** The top-most handle in the parent chain — itself for a root handle. */
  get root() {
    let h = this
    while (h.parent) h = h.parent
    return h
  }

  // what is tied to this handle while it is open is undone as it closes, by one listener however many there are
  /** @private */
  _onclose(fn) {
    if (!this._offs) {
      /** @private */
      this._offs = []
      this.once('close', () => this._offs.forEach((off) => off()))
    }
    this._offs.push(fn)
  }

  /**
   * Lazily-built file server for this identity. Root-only — child handles
   * reach it through `this.root.fileServer`.
   *
   * @returns {FileServer}
   */
  get fileServer() {
    if (this.parent) return this.root.fileServer
    if (!this._fileServer) {
      this._fileServer = new FileServer({
        store: this.store.store,
        resolve: (coreKey, info) => this._resolveCore(coreKey, info)
      })
    }
    return this._fileServer
  }

  /**
   * Lazily-built blob store for THIS handle's writing device, at the current rotation epoch.
   *
   * @returns {Blobs}
   */
  get blobs() {
    const stamp = this.store.keyring.current
    if (!stamp) return this._baseBlobs()
    let blobs = this._epochBlobs?.get(stamp)
    if (!blobs) {
      const entropy = this.store.keyring.entropy(stamp)
      blobs = this._makeBlobs(`blobs-${stamp}`, blobEpochKey(entropy), stamp)
      ;(this._epochBlobs ??= new Map()).set(stamp, blobs)
    }
    return blobs
  }

  /** The handle type of a child, null on the root. */
  get type() {
    return this.spec.meta.type || null
  }

  /**
   * Canonical id: the identity id on the root, the database key on a handle.
   *
   * @returns {string | null}
   */
  get id() {
    if (!this.parent) return this.identity.id
    return this.store?.key ? hid.encode(this.store.key) : null
  }

  /**
   * This device's id and name. `null` on a handle.
   *
   * @returns {{ id: string, name: string | null } | null}
   */
  get device() {
    if (this.parent) return null
    const k = this.store?.writerKey
    return k ? { id: hid.encode(k), name: this._opts.name || null } : null
  }

  /** @private */
  async _open() {
    if (!this.parent) this._onclose(follow(this))
    await this.store.ready()
    // a fresh device takes writes only once provisioned, and an operator waits for the open
    if (this._boot) await this.store.bootstrap(this._boot)
    this._pair = new Pairing({ mailbox: this.mailbox, db: this.store })
    await this._pair.ready()
    this.root._coreKeys.set(b4a.toHex(this.store.key), this.store.encryptionKey)
    if (!this.parent) {
      await this.fileServer.listen()
      await this.mailbox.ready()
      const prune = this.store.onUpdate('devices', () => {
        this._pruneAll().catch(this._onerror)
        this._tellClosed()
      })
      this._onclose(prune)
      if (this._bluetooth) {
        const off = this.store.onUpdate('profile', () => this._tell().catch(this._onerror))
        this._onclose(off)
        await this._tell()
      }
      // the joins on their way, at launch and as their rows move
      const report = (err) => this.closing || this._onerror(err)
      this._offJoins = this.store.onUpdate('handles', () => this._carryOn().catch(report))
      await this._carryOn().catch(report)
      await this._sweep().catch(this._onerror)
      this._reserve().catch(this._onerror)
      this._tellClosed()
      // the handles rows, keyed by push topic, for a cold push process that cannot read the root
      const off = this.store.onUpdate('handles', () => this._index().catch(this._onerror))
      this._onclose(off)
      await this._index()
    }
  }

  /** @private */
  async _close() {
    // before anything is awaited: an open from here on makes a new handle, never this one
    this.parent?.children?.delete(this)
    this.parent?._ending?.add(this)
    // a write that raced a suspend holds the close until the storage resumes, once a suspend still running settled
    if (this._sus) await named('the suspend', () => this._sus.resume(), this._onerror)
    // a call is left while the room can still write it
    await named(
      'the call',
      () => this.root._calls?.hangup(this).catch(this._onerror),
      this._onerror
    )
    this.root._coreKeys.delete(b4a.toHex(this.store.key))
    if (this._blobs?.key) this.root._coreKeys.delete(b4a.toHex(this._blobs.key))
    for (const b of this._epochBlobs?.values() || []) {
      if (b.key) this.root._coreKeys.delete(b4a.toHex(b.key))
    }
    for (const hex of this._blobKeys || []) this.root._coreKeys.delete(hex)
    this._disown()
    for (const r of [...this._kept]) r.destroy?.()
    this._kept.clear()
    if (this._discovery) this._discovery.destroy().catch(safetyCatch)

    const root = !this.parent
    this._offJoins?.()
    const steps = [
      ...[...(this._joining?.values() || [])].map((join) => [
        'a join',
        () => join.running?.abort()
      ]),
      // mirroring stops before any database closes, once the mailbox is done with it: blind peering reads
      // storage for each database it mirrors
      ...(root
        ? [
            ['the mailbox', () => this.mailbox.close()],
            ['mirroring', () => this.network.closePeering()]
          ]
        : []),
      ['the blobs', () => this._blobs?.close()],
      ...[...(this._epochBlobs?.values() || [])].map((b) => ['the blobs', () => b.close()]),
      ...[...(this.children || [])].map((c) => [`a ${c.type}`, () => c._end()]),
      ...[...(this._pending || [])].map((c) => [`a ${c.type}`, () => c._end()]),
      ...[...(this._ending || [])].map((c) => [`a ${c.type}`, () => c.closing]),
      ['pairing', () => this._pair?.close()]
    ]
    this._epochBlobs = null
    this.children?.clear()

    if (!root) {
      steps.push(
        ['the seal', () => this.parent._seal(this).catch(this._onerror)],
        ['the database', () => this.store.close()]
      )
    } else {
      const store = this.store.store
      const files = async () => {
        await this._fileServer?.close()
        this._fileServer = null
      }
      steps.push(
        ['bluetooth', () => this._bluetooth?.close()],
        ['the local store', () => this.local.close()],
        ['the file server', files],
        ['the database', () => this.store.close()],
        ['the network', () => this.network.close()],
        ['the store', () => store.close()],
        ['the storage', () => this._storage?.close()]
      )
    }
    try {
      await settle(steps, this._onerror)
    } finally {
      this.parent?._ending?.delete(this)
    }
  }

  /**
   * Tie a destroyable resource (a `watch` stream, a timer, any `{ destroy }`) to this handle, so callers
   * don't track cleanup. Tied by a holder, it is destroyed once the last holder closes the handle; tied by
   * a `handle` listener as it runs, an extension's watch, it follows the handle for as long as it is open.
   *
   * @template {{ destroy?: Function, once?: Function }} T
   * @param {T} resource
   * @returns {T}
   */
  own(resource) {
    if (this.closing || this.closed) {
      resource.destroy?.()
      return resource
    }
    const tied = this._arriving ? this._kept : this._owned
    tied.add(resource)
    resource.once?.('close', () => tied.delete(resource))
    return resource
  }

  /** @private */
  _disown() {
    for (const r of [...this._owned]) r.destroy?.()
    this._owned.clear()
  }

  // the verbs in lib/operators.js land here

  // an invite made to her, sealed with this room's keys to her devices in a room both are in, where
  // they find it. `from` crosses the bridge as its id
  /** @private */
  async _seat({ from, ...opts }) {
    const id = opts.to
    if (!this.parent) throw CeroError.INVALID("the root's invite links a device: no 'from'")
    if (id == null) throw CeroError.INVALID("an invite 'from' a handle is made 'to' a member of it")
    // its pass is sized before the invite is minted, as one that carries none
    if (opts.data != null) throw CeroError.INVALID("an invite 'from' a handle carries no data")
    if (typeof from === 'string') {
      const { data: row } = await this.root.store.get('handles', from)
      if (!row) throw CeroError.UNKNOWN('handle', from)
      const shared = await this.root._load(row.type, from)
      try {
        return await this._seat({ ...opts, from: shared })
      } finally {
        await shared.close()
      }
    }
    if (!(from instanceof Handle) || !from.parent) {
      throw CeroError.INVALID("'from' is a handle you both are in")
    }
    const { store } = from
    const { data: me } = await store.get('members', this.identity.id)
    if (!can(me?.role, WRITE)) throw CeroError.DENIED(null, `you cannot write in ${from.id}`)
    // a member's devices, which a removal takes with her
    const devices = (await store.get('devices')).data.filter((d) => d.memberId === id && d.key)
    if (!devices.length) throw CeroError.UNKNOWN('member', id)
    // one seat at a time: in, let in and not yet claimed, or seated and not come yet
    if (await promised(this.store, { id, publicKey: hid.decode(id) })) {
      throw CeroError.INVALID(`${id} is in already`)
    }
    const { data: invites } = await this.store.get('invites')
    if (invites.some((i) => i.to === id && !(i.expires && i.expires <= Date.now()))) {
      throw CeroError.INVALID(`${id} has an invite here already`)
    }
    // what would keep its pass out of `from` is checked first: an invite minted is live
    const at = Math.min(store.version, await store.dispatcher.version(store.view))
    if ((store.meta.since?.routes[`@${store.ns}/add-pass`] ?? 0) > at) {
      throw CeroError.UNSUPPORTED(`'add-pass' in ${from.id}`)
    }
    const { key, encryptionKey, keyring } = this.store
    const fields = { key, encryptionKey, epochs: keyring.all(), data: b4a.from(this.type) }
    if (!Pass.fits(devices, fields)) {
      throw CeroError.INVALID(
        `this room has too many keys to seal to her ${devices.length} devices`
      )
    }
    const invite = await this._invite({ ...opts, keys: devices.map((d) => d.key) })
    // a rotation under way as the invite went in may not name her: its key is read once it ends
    await this.store.rotation.settled()
    const epochs = keyring.all()
    // spent or revoked since: the rotation after that leaves her out, and so does this
    const { data: live } = await this.store.get('invites', b4a.toHex(Invite.parse(invite).id))
    if (!live) return invite
    const pass = Pass.seal(devices, { ...fields, epochs, invite })
    const row = { id: b4a.toHex(Identity.randomBytes(16)), to: id, pass, createdAt: Date.now() }
    await store.call('add-pass', row)
    return invite
  }

  // the same context, its refs writing into one batch; a fn that ignores it would write outside
  /** @private */
  async _tx(fn) {
    if (typeof fn !== 'function' || fn.length < 1) {
      throw CeroError.INVALID('tx(ctx, fn): fn takes the batch, (tx) => ...')
    }
    return this.store.tx((batch) => {
      const tx = Object.create(this)
      tx.store = batch
      for (const name of Object.keys(this.store.refs)) {
        tx[name] = new Ref(tx, name, this[name].kind, this[name].schema)
      }
      return fn(tx)
    })
  }

  /**
   * One holder done with it: a child stays open for the others. With its last, what they tied to it ends and it
   * stays open, idle, so a reopen finds it as it is; the root keeps `keepOpen` of them (16 by default) and one more
   * closes the least recently used, on its own. The root closes at once, after any `cero.link` or `cero.restore` on
   * it: one still waiting stops, one taking its place finishes first.
   * @returns {Promise<void>}
   */
  async close() {
    if (!this.parent) {
      // one swap may wait behind another: the root ends once none is left
      const swap = this._swap
      if (swap) return (swap.committing ? swap.done : swap.abort()).then(() => this.close())
      return this._end()
    }
    if (this._refs > 1) {
      this._refs--
      return
    }
    const idle = this.root._idle
    if (idle.has(this)) return
    const max = this.root._opts.keepOpen ?? KEEP_OPEN
    if (!max || this._refs === 0) return this._end()
    this._refs = 0
    this._disown()
    idle.add(this)
    if (idle.size <= max) return
    const [oldest] = idle
    oldest._end().catch(this._onerror)
  }

  /** @private one more holder: an idle handle is kept */
  _hold() {
    this.root._idle.delete(this)
    this._refs++
  }

  /**
   * Closed for every holder at once: pushed out past `keepOpen`, the parent closing, or the handle left for good.
   * @private
   */
  _end() {
    this.root._idle.delete(this)
    this._refs = 0
    return super.close()
  }

  // true ranks a handle as just used, false ranks it last until something lands in it
  /** @private */
  _active(on) {
    this.store.setActive(on)
  }

  /** @private */
  async _phrase() {
    return this.identity.toPhrase()
  }

  /** @private */
  async _send(address, value, { keep = true } = {}) {
    if (this.root.closing) throw CeroError.CLOSED('Mailbox')
    const to = decodeAddress(address)
    await this.root.mailbox.send(to, seal(this.identity, to, value), { keep })
  }

  /** @private */
  _inbox(secret, fn, { keep = true } = {}) {
    const to = Mailbox.getAddress(secret)
    const onmessage = async (bytes) => {
      const mail = unseal(to, bytes)
      if (!mail) return false
      await fn(mail.value, { id: mail.id, from: mail.from, device: mail.device })
    }
    const inbox = this.root.mailbox.receive(secret, onmessage, { keep })
    return () => inbox.close()
  }

  /**
   * Open a joined handle with the keys its reply delivered, once this writer is admitted.
   *
   * @param {string} type
   * @param {import('@cero-base/core/pairing').JoinResult} reply
   * @returns {Promise<Handle>}
   * @private
   */
  async _enter(type, reply, invite, taken = null) {
    const id = hid.encode(reply.key)
    // open here on another writer than the seat it enters on, the room is one this identity lost, or
    // whose seat never counted: it ends before the new seat opens it
    const stale = [...this.children].find((c) => c.id === id && !c.closing)
    const writer = taken ? taken.store.writerKey : reply.writer?.publicKey
    if (stale && writer && !b4a.equals(stale.store.writerKey, writer)) {
      await stale._end().catch(safetyCatch)
    }
    // a pass's join is already open, seated
    const child = /** @type {Child} */ (
      taken ||
        this._room({
          spec: pickHandle(this.spec, type),
          namespace: `${NS}/handle/${type}/${randomNs()}`,
          ...delivered(reply)
        })
    )
    // its row is listed while it joins: an open by id shares this child, a second on the same core deadlocks
    let publish = null
    let abort = null
    const inflight = new Promise((resolve, reject) => {
      publish = resolve
      abort = reject
    })
    inflight.catch(safetyCatch)
    this._loading?.set(id, inflight)
    try {
      await child.ready()
      // let in by a promise, the device that asked seats itself: its claim writes the member row. One
      // that enters on the row's keys leaves that promise to it, and takes its seat once she is in. Past
      // `durations.carry` the device that asked is taken for gone, and this one keeps its promise
      try {
        await child.store.claim({ timeout: durations.carry, own: true })
      } catch (err) {
        if (err.code !== 'TIMEOUT') throw err
        await child.store.claim({ timeout: 0 })
      }
      // admitted once our member row lands; the same apply seats a writer, a reader has no seat
      const member = await admitted(
        child.store,
        this.identity.id,
        b4a.toHex(Invite.parse(invite).id)
      )
      if (member.role !== 'reader' && !child.store.writable) {
        await child.store.whenWritable({ timeout: 0 })
      }

      await this._saveKeyPair(id, child.store.keyPair, invite)
      // seated on its own writer: its ask is answered, never read as one let in on another device
      await this.local.store.del('asks', hid.encode(child.store.keyPair.publicKey))

      const ts = Date.now()
      await this.store.call('add-handle', {
        id,
        type,
        key: child.store.key,
        encryptionKey: child.store.encryptionKey,
        epochs: c.encode(epochEntries, child.store.keyring.all()),
        name: null,
        createdAt: ts,
        updatedAt: ts,
        state: 'in',
        invite
      })
      this._adopt(child, {})
      publish(child)
      this._loading?.delete(id)
      return child
    } catch (err) {
      abort(err)
      this._loading?.delete(id)
      await child._end().catch(safetyCatch)
      throw err
    }
  }

  // a handle has its type's hooks before it opens, so no op it applies runs without them
  /** @private */
  _room(opts) {
    // a closing root has listed the rooms it closes: one opened now would outlive its stores
    if (this.closing || this.closed) throw CeroError.CLOSED('Handle')
    const child = new Handle({ parent: this, ...opts })
    for (const hook of this._typeHooks) hook.apply(child)
    this._pending.add(child)
    child._onclose(() => this._pending.delete(child))
    return child
  }
}

Object.assign(Handle.prototype, files, topics, status, join, invites, removals, children, members)

// the keys a pairing reply delivered, as a handle opens with them
function delivered({ key, encryptionKey, epochs, writer }) {
  return { key, encryptionKey, epochs, keyPair: writer }
}

// its member row once it lands, or why the room turned this device's writer away under `invite`
function admitted(db, id, invite) {
  return new Promise((resolve, reject) => {
    const done = (err, member) => {
      db.off('update', onupdate)
      db.off('close', onclose)
      if (err) reject(err)
      else resolve(member)
    }
    const check = async () => {
      const { data } = await db.get('members', id)
      if (data) return done(null, data)
      const refusal = await turned(db, invite)
      if (refusal) done(CeroError.DENIED(refusal.reason || null))
    }
    const onupdate = () => check().catch(done)
    const onclose = () => done(CeroError.CLOSED('Database'))
    db.on('update', onupdate)
    db.once('close', onclose)
    onupdate()
  })
}

// one step of a close: past durations.close it is named to onerror, once, and still waited for
async function named(name, step, onerror) {
  const timer = setTimeout(() => onerror(CeroError.TIMEOUT(`closing ${name}`)), durations.close)
  try {
    return await step()
  } finally {
    clearTimeout(timer)
  }
}

// run every teardown step, then surface the first failure: a bug must not leak the storage lock
async function settle(steps, onerror) {
  let failed = null
  for (const [name, step] of steps) {
    try {
      await named(name, step, onerror)
    } catch (err) {
      failed ??= err
    }
  }
  if (failed) throw failed
}
