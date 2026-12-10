import HyperDB from 'hyperdb'
import c from 'compact-encoding'
import crypto from 'hypercore-crypto'
import Hypercore from 'hypercore'
import ReadyResource from 'ready-resource'
import safetyCatch from 'safety-catch'
import b4a from 'b4a'
import hid from 'hypercore-id-encoding'

import {
  ACTION,
  ADMIN,
  ASKS,
  COLLECTION,
  COUNTERS,
  NAMESPACE,
  OWED,
  QUERY_RESERVED,
  RANK,
  REFUSALS,
  REMOVALS,
  SINGLE,
  WRITE
} from '../lib/constants.js'
import { genId } from '../lib/ids.js'
import { keyId } from '../lib/keys.js'
import { bounded, awaitEvent } from '../lib/wait.js'
import { tryDecode, struct } from '../lib/encoding.js'
import { buildRefs, resolveRef } from '../lib/refs.js'
import {
  subscribe,
  admission,
  can,
  filter,
  checkFields,
  checkRequired,
  stamp,
  inTurn
} from '../lib/utils.js'
import { wrap, unwrap } from './envelope.js'
import { byIndex, diffRows, follow, liveList, owned } from './rows.js'
import { EpochAutobee, Keyring, loadEpochs, plainId } from './encryption.js'
import { CeroError } from '../lib/errors.js'
import { Identity } from '../identity/index.js'
import { Rotation, removes } from './rotation.js'
import { makeDispatcher, BESPOKE, leftId, toldId, keysOf } from './dispatch.js'
import { keyPair } from '../mailbox/inbox.js'

const recovery = []
Hypercore.setRecoveryPeers(recovery)

const NO_HOOKS = []
const KNOWN = 'cero/known'
const keys = c.array(c.fixed32)
const PUSH_RETRY = 5000
const RANGE = ['gt', 'gte', 'lt', 'lte']
const point = struct([
  ['key', c.fixed32],
  ['length', c.uint]
])
const doNothing = async () => {}
const DRY_HOST = [
  Object.freeze({ addWriter: doNothing, removeWriter: doNothing, genesis: false }),
  Object.freeze({ addWriter: doNothing, removeWriter: doNothing, genesis: true })
]

/**
 * @typedef {object} DatabaseOpts
 * @property {import('corestore')} store                              Corestore (or compatible) used to materialize the autobee.
 * @property {import('../identity/index.js').Identity} identity       Long-lived member identity used to sign writer changes.
 * @property {import('../network/index.js').Network} [network]        Optional swarm; required for multi-writer replication; `store` is its store or a session of it.
 * @property {{ database: object, dispatch: { Router: new () => object, encode: (name: string, value: unknown) => Uint8Array, decode: (buf: Uint8Array) => { name: string, value: unknown } }, meta?: { ns?: string, version?: number, rules?: number, start?: number, target?: number, refs?: Record<string, { kind?: string, verb?: string }> } }} spec  Generated hyperdb + hyperdispatch spec.
 * @property {string} [namespace]                                     Corestore namespace; defaults to `cero`.
 * @property {Uint8Array} encryptionKey                               Encrypts it; a join hands it out, so never the identity's on a database you pair.
 * @property {Array<{ epoch: number, entropy: Uint8Array }> | null} [epochs]  Rotation epochs to prime the keyring with (delivered at join).
 * @property {Uint8Array | null} [key]                                Existing autobee key to reopen.
 * @property {boolean} [pinned]                                       Always announce and look up, outside the network's presence budget. The root.
 * @property {boolean} [root]                                         The identity's own database: a device key past a removed one stands while a device of the identity is seated on it.
 * @property {boolean} [push]                                         Push a notification through the mirrors after a local write to a ref whose meta declares `push`, naming the ref, so members learn of it while their app is dead.
 * @property {import('../identity/index.js').KeyPair} [keyPair]       This device's writer keypair; a fresh random one by default. Never the identity's, never the database key.
 * @property {Database | null} [parent]                               A database whose members this one follows: behind there, it is behind here too.
 * @property {(err: Error) => void} [onerror]                         Called when a node is skipped or refused, or the bee errors.
 *
 * Events: `update` (touched refs, a Set, after each applied batch that changed a row), `apply`
 * (one per applied op: `{ op, name, row, writerKey, seq }`, local and replicated), `writable`,
 * `unwritable`, `behind` (the database's version passed this build's contract).
 *
 * @typedef {Record<string, unknown>} Row  A row, fields by name.
 * @typedef {{ data: Row | null }} SingleResult
 * @typedef {{ data: Row[], total: number | null, size: number }} ListResult  `total` is null when a limited read skipped the full count — pass `{ total: true }` to force it.
 * @typedef {{ gt?: string, gte?: string, lt?: string, lte?: string, reverse?: boolean, limit?: number, search?: string, fields?: string[], total?: boolean }} Query
 * @typedef {{ kind: string, verb: string, name: string }} Ref
 * @typedef {object} HookContext
 * @property {string} op                                One of `put`, `set`, `del`, or an action name.
 * @property {string} name                              The ref the op targets.
 * @property {Record<string, unknown> | null} row       The incoming row; mutate it in `before` to change what lands.
 * @property {Record<string, unknown> | null} existing  The stored row, or null.
 * @property {string | null} id                         The row id for a `del`.
 * @property {string | null} memberId                   The writer's member id, null for a core no member owns yet (a join, a claim, genesis).
 * @property {string | null} role                       The writer's role, null likewise.
 * @property {string | null} device                     The writer's device, its id as `devices` holds it.
 * @property {number} ts                                The op's time, the same on every peer.
 * @property {boolean} [ranked]                        On removing a member or changing her rank: whether the writer's rank alone allows it. A rule answers `'grant'` to allow what rank refuses, `false` to refuse.
 * @property {(ref: string | { name: string }, query?: string | Record<string, unknown>) => Promise<{ data: unknown }>} get
 * @property {(ref: string | { name: string }, row: Record<string, unknown>) => Promise<{ data: Record<string, unknown> }>} put
 * @property {(ref: string | { name: string }, row: Record<string, unknown>) => Promise<void>} set
 * @property {(ref: string | { name: string }, id?: string) => Promise<void>} del
 * @typedef {(ctx: HookContext) => unknown} HookFn
 */

/**
 * Multi-writer database built on Autobee + HyperDB.
 */
export class Database extends ReadyResource {
  /** @param {Partial<DatabaseOpts>} [opts] */
  constructor(opts = {}) {
    super()
    if (!opts.store) throw CeroError.REQUIRED('store')
    if (!opts.identity) throw CeroError.REQUIRED('identity')
    if (!opts.spec?.database || !opts.spec?.dispatch) {
      throw CeroError.INVALID('spec must have database + dispatch')
    }
    if (!opts.encryptionKey) throw CeroError.REQUIRED('encryptionKey')
    if (opts.network && !opts.network.replicates(opts.store)) {
      throw CeroError.INVALID("store must be the network's store or a session of it")
    }

    /** @type {import('corestore')} */
    this.store = opts.store
    this.identity = opts.identity
    this.network = opts.network || null
    for (const key of this.network?.mirrors || []) {
      if (!recovery.some((k) => b4a.equals(k, key))) recovery.push(key)
    }
    this.spec = opts.spec
    this.meta = opts.spec.meta || { ns: NAMESPACE, refs: {} }
    this.ns = this.meta.ns || NAMESPACE
    this.refs = this.meta.refs || {}
    this.version = this.meta.version || 1
    this.rules = this.meta.rules || 1
    this.start = this.meta.start || 1
    this.target = this.meta.target || this.start
    /** @type {Database | null} */
    this.parent = opts.parent || null
    /** @private */
    this._behind = null
    /** @private @type {number | null} */
    this._dbVersion = null
    /** @private @type {number | null} */
    this._appliedVer = null
    /** @private */
    this._skipped = null
    /** @private */
    this._applied = false
    /** @private */
    this._landed = false
    /** @private @type {{ key: Uint8Array, length: number } | null} */
    this._vouched = null
    /** @private */
    this._hooked = 0
    /** @private */
    this._rebuilding = null
    /** @private */
    this._writes = new Set()
    this.namespace = opts.namespace || NAMESPACE
    this._writable = false
    this.encryptionKey = opts.encryptionKey
    this.keyring = new Keyring()
    if (opts.epochs) {
      for (const entry of opts.epochs) this.keyring.add(entry.stamp, entry.entropy, entry.epoch)
    }
    /** @private */
    this._delivered = !!opts.epochs?.length
    this.rotation = new Rotation(this)
    this.keyring.onmiss = (stamp) => this.rotation.meet(stamp)
    this.key = opts.key || null
    this.pinned = opts.pinned === true
    this.root = opts.root === true
    this.push = opts.push === true
    /** @private @type {Map<string, { name: string, kind: string, verb: string, col: string, meta: Record<string, unknown> }>} */
    this._refMap = buildRefs(this.ns, this.refs)
    /** @private @type {Map<string, { op: string, name: string, touch: string }>} */
    this._opInfo = new Map()
    /** @private @type {Map<string, { rows: (view: object) => Promise<{ rows: Row[], version: number }>, watchers: number }>}  The whole collections live lists keep, by collection path. */
    this._lists = new Map()
    /** @private @type {Map<string, string>} */
    this._pushes = new Map()
    for (const [name, ref] of this._refMap) {
      const touch = ref.kind !== ACTION ? name : '*'
      if (ref.kind === ACTION) {
        this._opInfo.set(`@${this.ns}/${name}`, { op: name, name, touch })
        if (ref.meta.push) this._pushes.set(name, name)
      } else {
        for (const op of ['add', 'set', 'del']) {
          this._opInfo.set(`@${this.ns}/${op}-${ref.verb}`, { op, name: ref.verb, touch })
          if (ref.meta.push) this._pushes.set(`${op}-${ref.verb}`, name)
        }
      }
    }
    this.keyPair = opts.keyPair || Identity.randomKeyPair()
    if (b4a.equals(this.keyPair.publicKey, this.identity.device.publicKey)) {
      throw CeroError.INVALID('the device keypair is never a writer — mint one')
    }

    /** @private */
    this._onerror = opts.onerror || ((err) => console.error(err))
    /** @private */
    this._room = keyPair(this.encryptionKey)
    this.bee = null
    this.dispatcher = null
    /** @private @type {string | null} */
    this._writerId = null
    /** @private */
    this._discovery = null
    /** @private @type {Uint8Array[]} */
    this._known = []
    /** @private */
    this._saved = ''
    /** @private */
    this._meeting = null
    /** @private */
    this._pushing = null
    /** @private */
    this._pushAgain = false
    /** @private */
    this._pushed = -1
    /** @private */
    this._pushRef = null
    /** @private */
    this._onResume = () => {
      if (!this._pushAgain) return
      this._pushAgain = false
      this._push(this._pushRef)
    }
    /** @private */
    this._txChain = null
    /** @private */
    this._held = new Map()

    /** @private */
    this._before = new Map()
    /** @private */
    this._after = new Map()
    /** @private */
    this._hooking = 0
    /** @private */
    this._touched = new Set()
    /** @private */
    this._seq = 0
    this.setMaxListeners(0)
    /** @type {Array<[string, unknown]> | null} */
    this.txQueue = null
  }

  /** @returns {Uint8Array | null} discovery key of the underlying bee */
  get discoveryKey() {
    return this.bee?.discoveryKey || null
  }
  /** @returns {Uint8Array | null} where a join is sealed to: the address the encryption key owns */
  get address() {
    return this._room?.publicKey || null
  }
  /** @returns {Uint8Array | null} this device's local writer key */
  get writerKey() {
    return this.bee?.local?.key || null
  }
  /** @returns {number | null} the database's version, or its parent's, while it is past this build's contract */
  get behind() {
    return this._behind ?? this.parent?.behind ?? null
  }
  /** @returns {Uint8Array[]} the network keys of the devices this database last replicated with, the latest first */
  get known() {
    return this._known
  }
  /** @returns {boolean} whether the bee accepts local writes */
  get writable() {
    return this._writable
  }
  /** @returns {number} number of ops in the local writer */
  get length() {
    return this.bee?.local?.length || 0
  }
  /** @returns {object | null} the materialized HyperDB view */
  get view() {
    return this.bee?.view || null
  }
  /** @returns {boolean} Whether a push notification is on its way to the mirrors. */
  get pushing() {
    return this._pushing !== null
  }

  /** @private */
  async _open() {
    await this.store.ready()
    await this.identity.ready()
    if (this.network) await this.network.ready()
    await this._onWriter(async (local) => {
      await loadEpochs(this.keyring, local)
      const skipped = await local.getUserData('cero/skipped')
      this._skipped = skipped ? c.decode(c.uint, skipped) : null
      if (await local.getUserData('cero/behind')) await local.setUserData('cero/behind', null)
    })
    this.dispatcher = makeDispatcher({
      spec: this.spec,
      ns: this.ns,
      start: this.start,
      contract: () => this.version,
      onskip: (s) => this._skip(s),
      build: () => [this.spec.database.versions.db, this.rules, this.version, this._skipped ?? 0],
      onerror: this._onerror,
      key: () => this.key,
      onepoch: (row) => this.rotation.learn(row),
      room: () => this._room,
      root: this.root,
      hooks: (phase, op) => this._hooks(phase, op),
      touch: (name) => this._touched.add(name),
      read: (view, name, query) => this._read(view, name, query)
    })

    const known = !!this.key
    try {
      await this._boot()
      const caught = this._skipped !== null && this._skipped <= this.version
      if (caught || (await this._foreign(this.view))) {
        await this._boot({ land: false, heads: await this._wipe() })
      }
      await this.rotation.hydrate()
      if (this._delivered) await this.rotation._save()
      this._track(await this.dispatcher.version(this.view))
      await this.rotation.pick()
    } catch (err) {
      await this._close().catch(safetyCatch)
      throw err
    }

    this.on('update', () => this.rotation.heal())
    this.rotation.heal()
    this._writable = this.bee.writable
    this._wire()
    if (this.network && !known) this._joinSwarm(this.bee, this.bee.discoveryKey)
    if (this.network) {
      const stored = await this.bee.local.getUserData(KNOWN)
      if (stored) this._known = c.decode(keys, stored)
      this._saved = signature(this._known)
      this._meet()
    }
  }

  /** @private */
  _wire() {
    const { bee } = this
    bee.on('writable', () => this._onwritable())
    bee.on('unwritable', () => {
      this._writable = false
      if (this._meeting) {
        this._meeting.destroy()
        this._meeting = null
        this._keep([])
      }
      this.emit('unwritable')
    })
    bee.on('error', this._onerror)
    bee.on('warning', this._onerror)
    bee.on('move-to', () => this._onmove(bee))
    bee.view.watch(() => {
      const hooked = this._hooked
      Promise.resolve().then(() => {
        if (this._hooked === hooked && this.bee === bee && !this.closing) {
          this.emit('update', new Set(['*']))
        }
      })
    })
    if (this.network && !this.network.mirrors.length) {
      bee.on('move-to', () => this._holdRoom().catch(safetyCatch))
      this._holdRoom().catch(safetyCatch)
    }
  }

  /** @private */
  async _close() {
    this.rotation.close()
    this.network?.off('resume', this._onResume)
    this._meeting?.destroy()
    this._meeting = null
    this._discovery?.destroy().catch(safetyCatch)
    this._discovery = null
    const held = [...this._held.values()]
    this._held.clear()
    for (const { range } of held) range.destroy()
    await Promise.allSettled(held.map(({ core }) => core.close()))
    if (this.bee) {
      await this.bee.close()
      this.bee = null
    }
  }

  /**
   * `true` ranks this database as just touched, `false` ranks it last: it keeps its slot on the
   * swarm only while one is spare, until the next update lands in it.
   *
   * @param {boolean} active
   */
  setActive(active) {
    if (this._discovery) active ? this._discovery.touch() : this._discovery.release()
  }

  /**
   * Register a pre-op hook. It runs at apply on every peer, inside the op's transaction;
   * returning `false` (or throwing) refuses the op everywhere.
   *
   * @param {string} op  A write (`put`, `set`, `del`), or an action's name.
   * @param {HookFn} hook
   * @returns {() => void} disposer
   */
  before(op, hook) {
    return addHook(this._before, op, hook)
  }

  /**
   * Register a post-op hook. It runs at apply on every peer, in the op's transaction, so it
   * may write derived rows through `ctx.put` / `ctx.set` / `ctx.del`. On an action it is what
   * the action does.
   *
   * @param {string} op  A write (`put`, `set`, `del`), or an action's name.
   * @param {HookFn} hook
   * @returns {() => void} disposer
   */
  after(op, hook) {
    return addHook(this._after, op, hook)
  }

  /**
   * Insert (or overwrite by id) a row, stamping `id`/`createdAt`/`updatedAt`: an overwrite keeps
   * the row's `createdAt`, and timestamps the caller passes are ignored.
   *
   * @param {string} name
   * @param {Record<string, unknown>} row
   * @returns {Promise<SingleResult | null>}
   */
  async put(name, row) {
    this.guard()
    const ref = this.ref(name)
    if (ref.kind === SINGLE) throw CeroError.INVALID(`${name} is a single: write it with set`)
    return { data: await this._merge(name, row, { upsert: true, merge: false }) }
  }

  /**
   * Upsert by merging with the existing row, preserving `createdAt`.
   *
   * @param {string} name
   * @param {Record<string, unknown>} row
   * @param {{ upsert?: boolean }} [opts]
   * @returns {Promise<SingleResult | null>}
   */
  async set(name, row, opts) {
    let merged
    if (this.txQueue) {
      merged = await this._merge(name, row, opts)
    } else {
      const turn = inTurn(this._txChain, () => this._merge(name, row, opts))
      this._txChain = turn
      merged = await turn
    }
    return merged ? { data: merged } : null
  }

  /**
   * Delete by id (collection) or wipe the whole single-row table.
   *
   * @param {string} name
   * @param {string} [id]
   * @returns {Promise<void | null>}
   */
  async del(name, id) {
    this.guard()
    const ref = this.ref(name)
    await this.write([[`del-${ref.verb}`, ref.kind === SINGLE ? { id: '' } : { id }]])
  }

  /**
   * Run a declared action: what the `after` hooks on its name do, at apply on every peer.
   *
   * @param {string} op
   * @param {Record<string, unknown>} [data]
   * @returns {Promise<void>}
   */
  async call(op, data = {}) {
    this.guard()
    if (this.refs[op]?.kind === ACTION && !this._after.get(op)?.length) {
      throw CeroError.INVALID(`action '${op}' has no after hook`)
    }
    await this.write([[op, data]])
  }

  /**
   * Rotate the encryption epoch: generate a fresh 32-byte secret, seal it to every current
   * member's identity key, and announce it through the log.
   *
   * @returns {Promise<{ epoch: number }>}
   */
  async rotate() {
    if (this.txQueue) throw CeroError.INVALID('rotate() cannot run inside tx()')
    return this.rotation.rotate()
  }

  /**
   * Batch every write made through the transaction handle passed to `fn` into a single
   * autobee append.
   *
   * @template T
   * @param {(tx: Database) => Promise<T> | T} callback
   * @returns {Promise<T>}
   */
  async tx(callback) {
    if (typeof callback !== 'function' || callback.length < 1) {
      throw CeroError.INVALID('tx(fn) — fn must accept the transaction handle: tx((tx) => ...)')
    }
    if (this.txQueue) return callback(this)
    const batch = Object.create(this)
    batch.txQueue = []
    try {
      let result
      try {
        result = await callback(batch)
      } finally {
        batch.spent = true
      }
      if (batch.txQueue.length) {
        const turn = inTurn(this._txChain, () => this.write(batch.txQueue))
        this._txChain = turn
        await turn
      }
      return result
    } catch (err) {
      if (this.closing || this.closed) throw CeroError.CLOSED('Database')
      throw err
    }
  }

  /**
   * Encode and append dispatch ops. Buffers into the active `tx` queue if one
   * is open.
   *
   * @param {Array<[string, unknown]>} ops
   * @returns {Promise<number | undefined>}  The stamp the last op was appended with; nothing when queued or when nothing changed.
   */
  async write(ops) {
    if (this.behind !== null && !leaving(ops, this.identity.id)) throw CeroError.BEHIND(this.behind)
    if (this.txQueue) {
      if (this.spent) throw CeroError.INVALID('a write through tx after its fn returned')
      for (const op of ops) this.txQueue.push(op)
      return
    }
    this.guard()
    return removes(ops) ? this.rotation.carry(ops) : this._write(ops)
  }

  /** @private */
  async _write(ops, queued = false) {
    for (;;) {
      const busy = this._rebuilding || (!queued && this.rotation.carrying)
      if (!busy) break
      await busy
    }
    this.guard()
    const writing = this._commit(ops)
    this._writes.add(writing)
    try {
      return await writing
    } finally {
      this._writes.delete(writing)
    }
  }

  /** @private */
  async _commit(ops) {
    const optimistic = !this.bee.writable && seatless(ops, this.identity.id)
    if (!this.bee.writable && !optimistic) throw CeroError.NOT_WRITABLE('Database')
    await this.bee.updated()
    const belowTarget = this._dbVersion === null || this.target > this._dbVersion
    const upgrading = ops.some(([op]) => op === 'upgrade')
    const raise = belowTarget && !upgrading ? await this._raises() : false
    const batch = raise ? [['upgrade', { version: this.target }], ...ops] : ops
    const action = ops.some(([op]) => this.refs[op]?.kind === ACTION)
    try {
      if (raise && !action && !(await this._changes(ops))) return
      const { wrapped, changed, stamp } = await this._dryRun(batch)
      if (!changed && !action) return
      if (this.behind !== null && !leaving(ops, this.identity.id)) {
        throw CeroError.BEHIND(this.behind)
      }
      await this.bee.append(wrapped.length === 1 ? wrapped[0] : wrapped, { optimistic })
      if (this.push) {
        for (const [op] of ops) {
          const name = this._pushes.get(op)
          if (name) {
            this._push(name)
            break
          }
        }
      }
      return stamp
    } catch (err) {
      if (this.closing || this.closed) throw CeroError.CLOSED('Database')
      throw err
    }
  }

  /** @private */
  _push(name) {
    this._pushRef = name
    if (!this.network?.mirrors.length || this.closing) return
    if (this._pushing || this.network.suspended) {
      this._pushAgain = true
      return
    }
    this._pushing = this._send().finally(() => {
      this._pushing = null
      if (!this._pushAgain) return
      this._pushAgain = false
      this._push(this._pushRef)
    })
  }

  /** @private */
  async _send() {
    for (let tries = 0; ; tries++) {
      if (this.closing || !this.bee) return
      if (this.network.suspended) {
        this._pushAgain = true
        return
      }
      const core = this.bee.local
      const index = core.length - 1
      if (index === this._pushed) return
      try {
        await this.network.peering().sendNotification(core, {
          roomKey: this.key,
          index,
          target: this.key,
          extra: b4a.from(this._pushRef)
        })
        this._pushed = index
        return
      } catch (err) {
        safetyCatch(err)
        if (tries) return
        await new Promise((resolve) => setTimeout(resolve, PUSH_RETRY).unref())
      }
    }
  }

  /**
   * Read a row. With no `query`: list all (collection) or fetch the one
   * record (single). With a string id: fetch that specific row.
   *
   * @param {string} name
   * @param {string | Query} [query]
   * @returns {Promise<SingleResult | ListResult>}
   */
  async get(name, query) {
    this.guard()
    while (this._rebuilding) await this._rebuilding
    return (await this._fromList(name, query)) ?? this._read(this.view, name, query)
  }

  /**
   * @private
   * @param {string} name
   * @param {string} id
   * @returns {Promise<Row | null>}
   */
  _vget(name, id) {
    return this.view.get(`@${this.ns}/${name}`, { id })
  }

  /**
   * Whether a member is out for good, as this device has seen it: `'removed'` by another member, `'left'` on her
   * own, or null while she is a member, never was one, or her going has not reached this device. A member let in
   * again after is a member: null.
   *
   * @param {string} memberId
   * @returns {Promise<'removed' | 'left' | null>}
   */
  async removed(memberId) {
    this.guard()
    if ((await this.get('members', memberId)).data) return null
    if (await this._vget(REMOVALS, memberId)) return 'removed'
    return (await this._vget(REMOVALS, leftId(memberId))) ? 'left' : null
  }

  /**
   * What a member's devices told this database of her device keys, 32 bytes each: those removed, and those that
   * stand.
   *
   * @param {string} memberId
   * @returns {Promise<{ removed: Uint8Array[], standing: Uint8Array[] }>}
   */
  async told(memberId) {
    this.guard()
    const row = await this._vget(REMOVALS, toldId(memberId))
    return { removed: keysOf(row?.removed), standing: keysOf(row?.standing) }
  }

  /**
   * The keys this database holds as removed, 32 bytes each: a device's own, and a removed member's identity.
   *
   * @returns {Promise<Uint8Array[]>}
   */
  async removals() {
    this.guard()
    const rows = await this.view.find(`@${this.ns}/${REMOVALS}`, {}).toArray()
    return rows.filter((row) => !row.id.includes(':')).map((row) => hid.decode(row.id))
  }

  /**
   * Who removed a member, from the record of her removal: null while none reached this device, and
   * for one who left on her own.
   *
   * @param {string} memberId
   * @returns {Promise<{ by: string | null } | null>}
   */
  async removal(memberId) {
    if ((await this.removed(memberId)) !== 'removed') return null
    return { by: (await this._vget(REMOVALS, memberId)).by ?? null }
  }

  /**
   * Resolves once another device or a mirror holds every block this device wrote.
   *
   * @returns {Promise<void>}
   */
  async held() {
    this.guard()
    const core = this.bee.local
    const { length } = core
    if (core.remoteContiguousLength >= length) return
    await awaitEvent(core, ['remote-contiguous-length'], () => {
      if (this.closing || core.closed) throw CeroError.CLOSED('Database')
      return core.remoteContiguousLength >= length ? null : undefined
    })
  }

  /**
   * Whether a device seated here, other than this one and those whose keys are `removed`, wrote a
   * node this view applied with every block this device wrote in its causal past, within `timeout`.
   * A peer that only holds those blocks may be a removed device, which passes them on to no one.
   *
   * @param {Uint8Array[]} removed
   * @param {number} timeout
   * @returns {Promise<boolean>}
   */
  async heard(removed, timeout) {
    this.guard()
    const { length } = this
    if (length === 0) return true
    return awaitEvent(
      this,
      ['update'],
      async () => {
        if (this.closing || this.closed) throw CeroError.CLOSED('Database')
        return (await this._heard(removed, length)) ? true : undefined
      },
      { timeout, coalesce: true, onTimeout: () => false }
    )
  }

  /** @private */
  async _heard(removed, length) {
    const { local } = this.bee
    const floor = (await this.bee.readOplog(local, length)).op.timestamp
    const stack = []
    for (const row of (await this.get('devices')).data) {
      if (row.id === this._writerId || !row.key || removed.some((k) => b4a.equals(k, row.key))) {
        continue
      }
      const key = hid.decode(row.id)
      const info = await this.bee.system.get(key)
      if (info) stack.push({ key, length: info.length })
    }
    const cores = new Map()
    const seen = new Set()
    try {
      while (stack.length) {
        const link = stack.pop()
        if (b4a.equals(link.key, local.key)) {
          if (link.length >= length) return true
          continue
        }
        const hex = b4a.toHex(link.key)
        const nodeId = `${hex}/${link.length}`
        if (link.length === 0 || seen.has(nodeId)) continue
        seen.add(nodeId)
        let core = cores.get(hex)
        if (!core) {
          core = this.bee.openCore(link.key)
          cores.set(hex, core)
        }
        await core.ready()
        if (!(await core.has(link.length - 1))) continue
        const { op } = await this.bee.readOplog(core, link.length)
        if (op.timestamp < floor) continue
        stack.push(...op.links, { key: link.key, length: link.length - 1 })
        if (op.witness) stack.push(op.witness.link)
      }
      return false
    } finally {
      for (const core of cores.values()) await core.close()
    }
  }

  /** @private */
  async _read(view, name, query) {
    const ref = this.ref(name)
    if (ref.kind === SINGLE) return { data: await view.findOne(ref.col, {}) }
    if (typeof query === 'string') return { data: await view.get(ref.col, { id: query }) }
    if (!query) {
      const rows = await view.find(ref.col, {}).toArray()
      if (rows.length > 1) rows.sort(byIndex)
      return { data: rows, total: rows.length, size: rows.length }
    }

    const { path, range, rest, sorted, count = path } = this._plan(name, query)
    const rows = await view.find(path, range).toArray()
    const { reverse, limit, ...where } = rest
    const matched = hasKeys(where) ? filter(rows, where) : rows
    if (!sorted && matched.length > 1) matched.sort(byIndex)
    if (reverse) matched.reverse()
    const data = limit === undefined ? matched : matched.slice(0, limit)
    return { data, total: await this._total(view, count, range, matched, query), size: data.length }
  }

  /**
   * Live snapshot stream — re-emits the latest `get()` result on every
   * underlying mutation. Destroy the stream to stop watching.
   *
   * @param {string} name
   * @param {Query} [query]
   * @returns {import('streamx').Readable}
   */
  watch(name, query) {
    this.guard()
    const scan = this._scan(name, query)
    if (!scan) {
      return subscribe({ get: () => this.get(name, query), watch: (fn) => this.onUpdate(name, fn) })
    }
    const kept = scan.where
      ? null
      : this._lists.get(scan.col) || { rows: liveList(scan.col, null), watchers: 0 }
    const rowsOf = kept ? kept.rows : liveList(scan.col, scan.where)
    let seen = 0
    let last = ''
    const read = async () => {
      this.guard()
      while (this._rebuilding) await this._rebuilding
      const { rows, version } = await rowsOf(this.view)
      if (version === seen) return null
      seen = version
      const result = page(rows, scan)
      if (scan.limit === undefined) return result
      const text = JSON.stringify(result)
      if (text === last) return null
      last = text
      return result
    }
    return follow((mark) => {
      const off = this.onUpdate(name, mark)
      if (kept && kept.watchers++ === 0) this._lists.set(scan.col, kept)
      return () => {
        off()
        if (kept && --kept.watchers === 0) this._lists.delete(scan.col)
      }
    }, read)
  }

  /**
   * What a query that reads a whole collection asks of its rows. Null for a query an index or a bound already
   * answers with a short read.
   *
   * @private
   * @param {string} name
   * @param {string | Query} [query]
   * @returns {{ col: string, where: Record<string, unknown> | null, reverse?: boolean, limit?: number } | null}
   */
  _scan(name, query) {
    const ref = this.ref(name)
    if (ref.kind !== COLLECTION || typeof query === 'string') return null
    const plan = query ? this._plan(name, query) : { path: ref.col, sorted: false, rest: {} }
    if (plan.path !== ref.col || plan.sorted) return null
    const { reverse, limit, ...where } = plan.rest
    return { col: ref.col, where: hasKeys(where) ? where : null, reverse, limit }
  }

  /**
   * A read of a whole collection answered from the rows a live list over it keeps, so it costs no read of the
   * view. The rows are copies, the caller's to change. Null when no list keeps the collection.
   *
   * @private
   * @param {string} name
   * @param {string | Query} [query]
   * @returns {Promise<ListResult | null>}
   */
  async _fromList(name, query) {
    if (this._lists.size === 0) return null
    const scan = this._scan(name, query)
    const kept = scan && this._lists.get(scan.col)
    if (!kept) return null
    const { rows } = await kept.rows(this.view)
    const result = page(scan.where ? filter(rows, scan.where) : rows, scan)
    result.data = result.data.map(owned)
    return result
  }

  /**
   * Delta subscription: batches of `{ prev, next }` row pairs instead of full snapshots.
   *
   * @param {string} name
   * @param {Query} [query]
   * @returns {import('streamx').Readable}
   */
  changes(name, query = {}) {
    this.guard()
    const { col } = this.ref(name)
    const { limit, reverse, total, ...rest } = query
    const matches = hasKeys(rest) ? (row) => filter([row], rest).length > 0 : null
    let at = null
    return follow(
      (mark) => this.onUpdate(name, mark),
      async () => {
        const { view } = this
        const snapshot = view.snapshot()
        const head = view.engine.head()
        const reset =
          at === null || at.view !== view || head === null || !b4a.equals(at.head.key, head.key)
        try {
          const changes = await diffRows(snapshot, col, reset ? null : at.head, matches, false)
          at = head && { head, view }
          return reset || changes.length ? { changes, reset } : null
        } finally {
          await snapshot.close().catch(() => {})
        }
      }
    )
  }

  /**
   * The rows of a collection that changed since `settle` was last called under `mark`, a name of the
   * caller's, so what follows a collection row by row goes on after a restart where it stopped. With no
   * point to start from, `reset` is true and `changes` holds every row. A caller that takes changes and
   * does not settle starts over at its next call. The point is kept on this device only.
   *
   * @param {string} name
   * @param {string} mark
   * @returns {Promise<{ changes: Array<{ prev: Row | null, next: Row | null }>, reset: boolean, settle: () => Promise<void> }>}
   */
  async since(name, mark) {
    this.guard()
    while (this._rebuilding) await this._rebuilding
    const { col } = this.ref(name)
    const pointKey = `cero/since/${mark}`
    const { local } = this.bee
    const snapshot = this.view.snapshot()
    const head = this.view.engine.head()
    try {
      const from = tryDecode(point, await local.getUserData(pointKey))
      const told = from ? await diffRows(snapshot, col, from, null, true) : null
      const changes = told ?? (await diffRows(snapshot, col, null, null, false))
      if (changes.length) await local.setUserData(pointKey, null)
      return {
        changes,
        reset: told === null,
        settle: async () => {
          if (this.bee?.local === local) await local.setUserData(pointKey, c.encode(point, head))
        }
      }
    } finally {
      await snapshot.close().catch(safetyCatch)
    }
  }

  /**
   * Provision this device. Its writer core was minted when the database opened and this
   * device is its only author, ever.
   *
   * @param {{ name?: string | null, isMobile?: boolean, recovering?: boolean, timeout?: number }} [opts]
   * @returns {Promise<{ id: Uint8Array, writer: import('../identity/index.js').KeyPair }>}
   */
  async bootstrap({ name, isMobile, recovering = false, timeout = 30000 } = {}) {
    this.guard()
    const ts = Date.now()
    const device = {
      id: this._writerId,
      name: name || null,
      isMobile: isMobile === true,
      createdAt: ts,
      updatedAt: ts
    }
    if (recovering) {
      await this.claim({ timeout })
      await this._raise()
      await this.write([
        [
          'set-device',
          this.dispatcher.cut(`@${this.ns}/set-device`, device, await this._stamp(this.view))
        ]
      ])
    } else {
      await this.write([
        ['upgrade', { version: this.target }],
        ['add-writer', this._admission(this.writerKey, ts)],
        [
          'add-member',
          {
            id: this.identity.id,
            key: this.writerKey,
            role: 'owner',
            name: name || null,
            createdAt: ts,
            updatedAt: ts
          }
        ],
        ['set-device', device]
      ])
    }
    return { id: this.writerKey, writer: this.keyPair }
  }

  /**
   * Seat this device's writer where its identity is a member, or was promised to be one: wait
   * for the member row or the promise, append the add-writer the identity signs from this
   * device's own core, and resolve once it writes. A member whose role cannot write takes no
   * seat; a promise made to her is kept all the same, and resolves at this device's row. A claim
   * that left this device nothing is made again once her member row or a promise made to her is
   * new. Rejects `DENIED`, with the reason, once the room shows this writer turned away: its
   * promise withdrawn. With `own`, a promise made for another of her devices is left to that
   * device: for one opening a database another of her devices joined, on a view that may hold
   * the promise and not yet the claim that kept it.
   *
   * @param {{ timeout?: number, own?: boolean }} [opts]
   * @returns {Promise<void>}
   */
  async claim({ timeout = 30000, own = false } = {}) {
    this.guard()
    if (this.bee.writable) return
    try {
      const { role, promised, against } = await this._member(timeout, () => this._standing(own))
      if (this.bee.writable || (!promised && !can(role, WRITE))) return
      const stamp = await this._stamp(this.view)
      const op = this.dispatcher.encode(
        `@${this.ns}/add-writer`,
        this._admission(this.writerKey),
        stamp
      )
      await this.bee.append(wrap(stamp, op), { optimistic: true })
      await this.bee.local.setUserData('cero/claim', against)
      await this.bee.update()
      const { kept } = await this._member(timeout, () => this._kept(role))
      if (!kept) await this.claim({ timeout, own })
    } catch (err) {
      if (this.closing || this.closed) throw CeroError.CLOSED('Database')
      throw err
    }
  }

  /**
   * Resolve once the bee becomes writable, or reject after `timeout` ms.
   *
   * @param {{ timeout?: number }} [opts]
   * @returns {Promise<void>}
   */
  async whenWritable({ timeout = 30000 } = {}) {
    this.guard()
    if (this.writable) return
    await awaitEvent(this, ['writable'], () => (this.writable ? null : undefined), {
      timeout,
      label: 'whenWritable'
    })
  }

  /** @private */
  async _onwritable() {
    try {
      await this.bee.updated()
    } catch {
      return
    }
    if (this._writable || !this.bee.writable || this.closing || this.closed) return
    this._writable = true
    if (this.opened && this.network && !this._meeting) this._meet()
    this.emit('writable')
  }

  /**
   * Learn epochs handed over after the open, as a root carries them for a handle. One is kept
   * once its announcement applied here and the secret meets the commitment it carries; one whose
   * announcement has not applied yet waits for it, and is checked then.
   *
   * @param {Array<{ epoch: number, stamp: number, entropy: Uint8Array }>} epochs
   * @param {string} [from]  The device that sent them, when one did.
   * @returns {Promise<void>}
   */
  async learn(epochs, from) {
    this.guard()
    const rows = await this.rotation._epochs()
    let added = false
    for (const entry of epochs) {
      if (entry.entropy?.byteLength !== 32) continue
      const row = rows.find((r) => r.stamp === entry.stamp)
      if (!row) this.rotation.keep(entry, from)
      if (!row?.commit || this.rotation.held(row)) continue
      if (!b4a.equals(crypto.hash(entry.entropy), row.commit)) continue
      this.keyring.add(entry.stamp, entry.entropy, entry.epoch)
      added = true
    }
    if (!added) return
    await this.rotation.pick()
    await this.rotation._save()
  }

  /**
   * @returns {Promise<boolean>} Whether this device asked for keys it lacks and its ask still stands.
   */
  async owed() {
    this.guard()
    return !!(await this._vget(ASKS, this._writerId))
  }

  /**
   * @returns {Promise<boolean>} Whether every device this database removed is out of the key this
   * device writes under: no rotation is owed, and this device holds the newest key.
   */
  async rotated() {
    this.guard()
    const owed = await this.view.get(`@${this.ns}/${COUNTERS}`, { name: OWED })
    return !owed?.value && !(await this.rotation.lacks())
  }

  /**
   * Remove a peer's writer key from the indexer set.
   *
   * @param {Uint8Array} publicKey
   * @returns {Promise<void>}
   */
  async removeWriter(publicKey) {
    this.guard()
    if (!b4a.isBuffer(publicKey)) throw CeroError.INVALID('publicKey must be a buffer')
    const writer = Hypercore.key({ version: this.store.manifestVersion, signers: [{ publicKey }] })
    await this.write([['del-writer', this._admission(writer)]])
  }

  /**
   * Throw if the handle is closing/closed or the bee isn't ready yet.
   *
   * @returns {void}
   */
  guard() {
    if (this._hooking) {
      throw CeroError.INVALID('operators are not available inside a hook, use ctx.put / ctx.get')
    }
    if (this.closing || this.closed) throw CeroError.CLOSED('Database')
    if (!this.bee) throw CeroError.NOT_READY('Database', 'db')
  }

  /**
   * Resolve a table name to its normalized `{ name, kind, verb }` ref.
   *
   * @param {string} name
   * @returns {Ref}
   */
  ref(name) {
    return resolveRef(this._refMap, name)
  }

  /**
   * Namespaced collection path for a ref.
   *
   * @param {Ref} ref
   * @returns {string}
   */
  col(ref) {
    return ref.col || `@${this.ns}/${ref.name}`
  }

  /** @private */
  async _onWriter(task) {
    const session = this.store.namespace(this.namespace)
    const local = session.get({
      keyPair: this.keyPair,
      manifest: {
        version: this.store.manifestVersion,
        signers: [{ publicKey: this.keyPair.publicKey }]
      },
      active: false
    })
    await local.ready()
    try {
      await task(local)
    } finally {
      await session.close()
    }
  }

  /** @private */
  async _boot({ land = true, heads = null } = {}) {
    this._dbVersion = null
    this._appliedVer = null
    const bee = new EpochAutobee(this.store.namespace(this.namespace), this.key, {
      keyPair: this.keyPair,
      encryptionKey: this.encryptionKey,
      keyring: this.keyring,
      optimistic: true,
      fastForward: land ? undefined : false,
      wakeup: this.network?.wakeup || undefined,
      open: (b) => HyperDB.bee2(b, this.spec.database, { autoUpdate: true }),
      warmup: (view) => this.dispatcher.version(view),
      isTrusted: this._isTrusted.bind(this),
      mostRecentTrusted: this._mostRecentTrusted.bind(this),
      apply: this._apply.bind(this),
      update: this._update.bind(this)
    })
    if (this.network && this.key) this._joinSwarm(bee, crypto.discoveryKey(this.key))
    this.bee = bee
    await bee.ready()
    this.key = bee.key
    this._writerId = keyId(bee.local.key)
    await bee.update()
    if (!heads) return
    bee.hintWakeup(heads)
    await bee.update()
  }

  /** @private */
  async _isTrusted(writer, view, boundReads = true) {
    try {
      const read = boundReads ? bounded : (promise) => promise.then((value) => ({ value }))
      const row = await read(view.get(`@${this.ns}/devices`, { id: keyId(writer) }))
      if (!row) return false
      if (row.value) {
        const member = await read(view.get(`@${this.ns}/members`, { id: row.value.memberId }))
        return RANK[member?.value?.role] >= RANK[ADMIN]
      }
      const firstDevice = await read(view.find(`@${this.ns}/devices`, { limit: 1 }).toArray())
      return (
        !!firstDevice &&
        firstDevice.value.length === 0 &&
        !!this.key &&
        b4a.equals(writer, this.key)
      )
    } catch {
      return false
    }
  }

  /** @private */
  async _mostRecentTrusted(target, reference) {
    if (reference || target === this.view) return null
    return (await this._isTrusted(this.writerKey, target)) ? null : this._vouched
  }

  /** @private */
  async _vouch(nodes, view) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const { key, length } = nodes[i]
      if (i < nodes.length - 1 && b4a.equals(key, nodes[i + 1].key)) continue
      if (!(await this._isTrusted(key, view, false))) continue
      this._vouched = { key, length }
      return
    }
  }

  /** @private */
  async _apply(nodes, view, host) {
    const ready = []
    const hasPlain = this.bee.plain.size > 0
    for (const node of nodes) {
      const op = unwrap(node.value)
      if (!op) {
        this._onerror(CeroError.INVALID('an op with no envelope'))
        continue
      }
      if (hasPlain && this.bee.plain.has(plainId(node.key, node.length - 1))) {
        let joins = false
        try {
          const { name } = this.spec.dispatch.decode(op.body)
          joins = name === `@${this.ns}/join` || name === `@${this.ns}/cancel-join`
        } catch {}
        if (!joins) {
          this._onerror(
            CeroError.REFUSED(
              'key',
              'a block written without the key carries a join or its cancel only'
            )
          )
          continue
        }
      }
      ready.push({ ...node, value: op.body, version: op.version })
    }
    this._applied = true
    const { landed, ops, changed, vouched, version } = await this.dispatcher.apply(
      ready,
      view,
      host
    )
    this._appliedVer = version
    await this.rotation.pick(view)
    if (vouched) this._vouched = vouched
    else await this._vouch(nodes, view)
    if (landed.length > 0) this._landed = true
    this._notify(landed, changed, ops)
  }

  /** @private */
  async _update(db) {
    this._hooked++
    await db.update()
    const version =
      this._applied && this._appliedVer != null
        ? this._appliedVer
        : await this.dispatcher.version(db)
    this._track(version)
    const touched = this._touched
    const quiet = this._applied && touched.size === 0
    const landed = this._landed
    this._touched = new Set()
    this._applied = false
    this._appliedVer = null
    this._landed = false
    if (!quiet) this.emit('update', touched.size === 0 ? new Set(['*']) : touched)
    if (!quiet || landed) this._discovery?.touch()
  }

  /** @private */
  _joinSwarm(bee, discoveryKey) {
    this.network.attach(bee)
    if (this.push && !this._discovery) this.network.on('resume', this._onResume)
    this._discovery ??= this.network.join(discoveryKey, { pin: this.pinned })
  }

  /** @private */
  _meet() {
    const { key, discoveryKey } = this.bee.wakeupCapability
    const add = (peers) => {
      let known = this._known
      for (const { stream } of peers) {
        const remoteKey = stream.remotePublicKey
        if (!this.network.replicator?.hasConnection(remoteKey)) continue
        if (this.network.mirrors.some((mirror) => b4a.equals(mirror, remoteKey))) continue
        known = [remoteKey, ...known.filter((k) => !b4a.equals(k, remoteKey))]
      }
      this._keep(known.slice(0, this.network.presence.known))
    }
    this._meeting = this.network.wakeup.session(key, {
      discoveryKey,
      active: false,
      onpeeradd: (peer) => add([peer])
    })
    add(this._meeting.peers)
  }

  /** @private */
  _keep(known) {
    this._known = known
    this._discovery?.know(known)
    const saved = signature(known)
    if (saved === this._saved || this.closing || !this.bee) return
    this._saved = saved
    const { bee } = this
    ;(async () => {
      await bee.ready()
      await bee.local.setUserData(KNOWN, known.length ? c.encode(keys, known) : null)
    })().catch((err) => {
      this._saved = null
      if (bee === this.bee && !this.closing) this._onerror(err)
    })
  }

  /** @private */
  async _holdRoom() {
    const { bee } = this
    const { views } = await bee.cores({ all: true })
    if (bee !== this.bee) return
    for (const key of views) this._hold(key)
    for await (const writer of bee.system.list()) {
      if (bee !== this.bee) return
      this._hold(writer.key, writer.length)
    }
  }

  /** @private */
  _hold(key, end = -1) {
    const id = b4a.toHex(key)
    const held = this._held.get(id)
    if (this.closing || (held && (held.end === -1 || end <= held.end))) return
    const other = end !== -1 && !b4a.equals(key, this.bee.local.key)
    const group = other ? this.bee.wakeupCapability?.discoveryKey || null : null
    const core = held ? held.core : this.store.get({ key, active: false, group })
    held?.range.destroy()
    this._held.set(id, { core, end, range: core.download({ start: 0, end }) })
  }

  /** @private */
  _hooks(phase, op) {
    const hooks = (phase === 'before' ? this._before : this._after).get(op)
    if (!hooks?.length) return NO_HOOKS
    return hooks.map((hook) => async (context) => {
      this._hooking++
      let result
      try {
        result = hook(context)
      } finally {
        this._hooking--
      }
      return await result
    })
  }

  /** @param {string} name @param {() => void} listener @returns {() => void} */
  onUpdate(name, listener) {
    const tick = (touched) => (touched.has('*') || touched.has(name)) && listener()
    this.on('update', tick)
    return () => this.off('update', tick)
  }

  /** @private */
  _notify(nodes, changed, decodedOps) {
    const listened = this.listenerCount('apply') > 0
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      let decoded = decodedOps?.[i]
      if (!decoded) {
        try {
          decoded = this.spec.dispatch.decode(node.value)
        } catch (err) {
          if (changed) this._touched.add('*')
          safetyCatch(err)
          continue
        }
      }
      let info = this._opInfo.get(decoded.name)
      if (!info) {
        const verb = decoded.name.slice(decoded.name.indexOf('/') + 1)
        const dash = verb.indexOf('-')
        info = {
          op: dash < 0 ? verb : verb.slice(0, dash),
          name: dash < 0 ? verb : verb.slice(dash + 1),
          touch: '*'
        }
        this._opInfo.set(decoded.name, info)
      }
      if (changed) this._touched.add(info.touch)
      if (listened) {
        this.emit('apply', {
          op: info.op,
          name: info.name,
          row: decoded.value,
          writerKey: node.key,
          length: node.length,
          seq: this._seq++
        })
      }
    }
  }

  /** @private */
  async _merge(name, row, { upsert = true, merge = true } = {}) {
    this.guard()
    const ref = this.ref(name)
    checkFields(name, ref.meta, row)
    const existing = ref.kind === SINGLE || row?.id ? (await this.get(name, row?.id)).data : null
    if (!upsert && !existing) return null
    const base = merge ? { ...existing, ...row } : { ...row, id: row.id || genId() }
    const stored = ref.kind === SINGLE ? base : stamp(base, existing?.createdAt)
    checkRequired(name, ref.meta, stored)
    if (ref.kind === COLLECTION && !stored.id) stored.id = genId()
    const adds = !merge || (ref.kind === COLLECTION && upsert && !BESPOKE.has(ref.verb))
    const op = `${adds ? 'add' : 'set'}-${ref.verb}`
    let payload = stored
    if (merge && ref.verb === 'member' && !('role' in row)) {
      payload = { ...stored, role: '' }
    } else if (merge && ref.verb === 'handle' && !('state' in row)) {
      payload = { ...stored, state: null }
    }
    await this.write([[op, payload]])
    return stored
  }

  /** @private */
  async _foreign(view) {
    const built = await this.dispatcher.built(view)
    const own = [this.spec.database.versions.db, this.rules, this.version, this._skipped ?? 0]
    return built !== null && built.some((n, i) => n !== own[i])
  }

  /** @private */
  _onmove(bee = this.bee) {
    const prev = this._rebuilding
    const next = (async () => {
      await prev
      if (bee === this.bee && !this.closing && (await this._foreign(bee.view))) {
        await this._rebuild()
      }
    })()
      .catch(this._onerror)
      .finally(() => {
        if (this._rebuilding === next) this._rebuilding = null
      })
    this._rebuilding = next
  }

  /** @private */
  async _rebuild() {
    await Promise.allSettled(this._writes)
    const heads = await this._wipe()
    if (this.closing) return
    await this._boot({ land: false, heads })
    this._wire()
  }

  /** @private */
  async _wipe() {
    const heads = []
    for await (const { key, length } of this.bee.system.list()) heads.push({ key, length })
    await this.bee.close()
    await this._onWriter(async (writer) => {
      await writer.setUserData('autobee/head', null)
      await writer.setUserData('cero/skipped', null)
    })
    this._skipped = null
    this._dbVersion = null
    return heads
  }

  /** @private */
  _skip(version) {
    if (this._skipped !== null && version >= this._skipped) return
    this._skipped = version
    this.bee.local.setUserData('cero/skipped', c.encode(c.uint, version)).catch(this._onerror)
  }

  /** @private */
  _track(version) {
    this._dbVersion = version
    const behind = version > this.version ? version : null
    if (behind === this._behind) return
    this._behind = behind
    if (behind !== null) this.emit('behind', behind)
  }

  /** @private */
  async _raise() {
    if (!this.closing && !this.closed && (await this._raises())) {
      await this.write([['upgrade', { version: this.target }]])
    }
  }

  /** @private */
  async _raises() {
    if (!this.writable || this.behind !== null) return false
    if (this._dbVersion !== null && this.target <= this._dbVersion) return false
    if (this.target <= (await this.dispatcher.version(this.view))) return false
    const me = await this._vget('members', this.identity.id)
    return RANK[me?.role] >= RANK[ADMIN]
  }

  /** @private */
  async _changes(ops) {
    try {
      return (await this._dryRun(ops)).changed
    } catch {
      return true
    }
  }

  /** @private */
  async _stamp(view, version = null) {
    return Math.min(this.version, version ?? (await this.dispatcher.version(view)))
  }

  /** @private */
  async _seatless() {
    const since = this.meta.since?.routes[`@${this.ns}/ask-key`] ?? 0
    return since <= (await this._stamp(this.view))
  }

  /** @private */
  async _dryRun(ops) {
    const tx = this.view.transaction()
    const host = DRY_HOST[this.bee.system.isGenesis() ? 1 : 0]
    const ts = Math.max(Date.now(), this.bee.system.timestamp || 0)
    const wrapped = []
    let stamp = 0
    let knownVersion = this._dbVersion
    let authClean = true
    const onAuthDirty = () => {
      authClean = false
    }
    try {
      for (const [op, payload] of ops) {
        stamp = await this._stamp(tx, knownVersion)
        const key = this.writerKey
        if (!key) throw CeroError.CLOSED('Database')
        const value = this.dispatcher.encode(`@${this.ns}/${op}`, payload, stamp)
        await this.dispatcher.dispatch(value, {
          host,
          view: tx,
          baseView: authClean ? this.view : null,
          onAuthDirty,
          key,
          writerId: this._writerId,
          dbKey: this.key,
          stamp,
          ts
        })
        if (op === 'upgrade') knownVersion = null
        wrapped.push(wrap(stamp, value))
      }
      return { wrapped, changed: tx.updated(), stamp }
    } finally {
      try {
        await tx.close()
      } catch (err) {
        safetyCatch(err)
      }
    }
  }

  /** @private */
  _plan(name, query = {}) {
    const ref = this.refs[name]
    const col = `@${this.ns}/${name}`
    const rest = { ...query }
    const equalKeys = []
    for (const key in query) {
      if (Object.hasOwn(query, key) && !QUERY_RESERVED.has(key)) equalKeys.push(key)
    }
    const hasRange = RANGE.some((k) => query[k] !== undefined)
    const indexName = equalKeys.length ? matchIndex(ref?.indexes, equalKeys) : null
    if (indexName) {
      const values = {}
      for (const field of equalKeys) values[field] = query[field]
      const range = { gte: values, lte: values }
      if (!query.search && !hasRange) pushWindow(range, rest)
      return { path: `${col}-${indexName}`, range, rest, sorted: true }
    }
    if (!equalKeys.length && !query.search) {
      if (hasRange) {
        const range = {}
        for (const bound of RANGE) {
          if (query[bound] !== undefined) range[bound] = { id: query[bound] }
        }
        pushWindow(range, rest)
        return { path: col, range, rest, sorted: true }
      }
      if (ref?.orderIndex) {
        const range = {}
        pushWindow(range, rest)
        if (range.limit !== undefined) {
          return { path: `${col}-index`, range, rest, sorted: true, count: col }
        }
        return { path: col, range: {}, rest: { ...rest, reverse: range.reverse }, sorted: false }
      }
    }
    return { path: col, range: {}, rest, sorted: false }
  }

  /** @private */
  async _total(view, path, range, matched, query) {
    if (range.limit === undefined || matched.length < range.limit) return matched.length
    if (!query?.total) return null
    const { limit, reverse, ...bounds } = range
    return (await view.find(path, bounds).toArray()).length
  }

  /** @private */
  _member(timeout, find) {
    return awaitEvent(this, ['update', 'writable'], async () => (await find()) || undefined, {
      timeout,
      label: 'waiting for the member row'
    })
  }

  /** @private */
  async _standing(own = false) {
    const [{ data: member }, { data: requests }, { data: device }] = await Promise.all([
      this.get('members', this.identity.id),
      this.get('requests'),
      this.get('devices', this._writerId)
    ])
    if (this.length > 0 && !device && !requests.some((row) => row.id === this._writerId)) {
      await this._refused()
      if (!(await this._caught())) return null
    }
    const made = requests.filter(
      (row) => row.promised && b4a.equals(row.identity, this.identity.publicKey)
    )
    const against = b4a.from(JSON.stringify([member?.role, made.map((row) => row.id)]))
    const claimed = device ? null : await this.bee.local.getUserData('cero/claim')
    if (claimed && b4a.equals(claimed, against)) return null
    const mine = made.filter((row) => b4a.equals(row.key, this.identity.device.publicKey))
    if (member) return { role: member.role, promised: mine.length > 0 && !device, against }
    const [first] = own ? mine : made
    return first ? { role: first.role, promised: true, against } : null
  }

  /** @private */
  async _kept(role) {
    await this._refused()
    const caught = await this._caught()
    const seat = can(role, WRITE)
    const kept = seat ? this.writable : !!(await this.get('devices', this._writerId)).data
    return kept || (caught && !(seat && this.bee.writable)) ? { kept } : null
  }

  /** @private */
  async _caught() {
    const info = await this.bee.system.get(this.writerKey)
    return !!info && info.length >= this.length
  }

  /** @private */
  async _refused() {
    const refusal = await this._vget(REFUSALS, this._writerId)
    if (!refusal) return
    const joined = refusal.invite && (await this.bee.local.getUserData('cero/join'))
    if (joined && b4a.toHex(joined) !== refusal.invite) return
    throw CeroError.DENIED(refusal.reason || null)
  }

  /** @private */
  _admission(writer, ts = Date.now()) {
    return {
      master: this.identity.publicKey,
      writer,
      proof: this.identity.sign(admission(this.key, writer, this.writerKey)),
      ts
    }
  }
}

function addHook(hooks, op, hook) {
  if (typeof hook !== 'function') throw CeroError.INVALID('hook fn must be a function')
  let registered = hooks.get(op)
  if (!registered) {
    registered = []
    hooks.set(op, registered)
  }
  registered.push(hook)
  return () => {
    const index = registered.indexOf(hook)
    if (index >= 0) registered.splice(index, 1)
  }
}

/**
 * @param {Row[]} rows  The rows a query keeps, in reading order. Not changed.
 * @param {{ reverse?: boolean, limit?: number }} window
 * @returns {{ data: Row[], total: number, size: number }}
 */
function page(rows, { reverse, limit }) {
  const ordered = reverse ? rows.slice().reverse() : rows.slice()
  const data = limit === undefined ? ordered : ordered.slice(0, limit)
  return { data, total: rows.length, size: data.length }
}

/**
 * @param {Record<string, unknown>} query
 * @returns {boolean}
 */
function hasKeys(query) {
  for (const key in query) if (Object.hasOwn(query, key) && query[key] !== undefined) return true
  return false
}

function leaving(ops, id) {
  return ops.length === 1 && ops[0][0] === 'del-member' && ops[0][1]?.id === id
}

function seatless(ops, id) {
  if (ops.length !== 1) return false
  const [name, value] = ops[0]
  return (
    leaving(ops, id) ||
    (name === 'set-member' && value?.id === id) ||
    name === 'revoke' ||
    name === 'ask-key' ||
    name === 'del-owed'
  )
}

function signature(known) {
  return known
    .map((key) => b4a.toHex(key))
    .sort()
    .join()
}

function matchIndex(indexes, equalKeys) {
  for (const [name, fields] of Object.entries(indexes || {})) {
    const ordered = fields.at(-1) === 'index' && !equalKeys.includes('index')
    const indexKeys = ordered ? fields.slice(0, -1) : fields
    if (indexKeys.length === equalKeys.length && indexKeys.every((f) => equalKeys.includes(f))) {
      return name
    }
  }
  return null
}

function pushWindow(range, rest) {
  if (rest.reverse === true) range.reverse = true
  if (rest.limit !== undefined) range.limit = rest.limit
  delete rest.reverse
  delete rest.limit
}
