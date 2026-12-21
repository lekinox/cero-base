import Hypercore from 'hypercore'
import c from 'compact-encoding'
import crypto from 'hypercore-crypto'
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
  RANK,
  REFUSALS,
  REMOVALS,
  SINGLE,
  WRITE
} from '../lib/constants.js'
import { copyKey, copyPair } from '../lib/secret.js'
import { keysOf } from '../lib/keys.js'
import { awaitEvent, follow, track } from '../lib/wait.js'
import { tryDecode, struct } from '../lib/encoding.js'
import { buildRefs, prepareRow, resolveRef } from '../lib/refs.js'
import * as queries from '../lib/query.js'
import { admission, can, checkFields, inTurn } from '../lib/utils.js'
import { wrap } from './envelope.js'
import * as rows from './rows.js'
import { Keyring } from './encryption.js'
import { CeroError } from '../lib/errors.js'
import { Identity } from '../identity/index.js'
import { Replica } from './replica.js'
import { Rotation, removes } from './rotation.js'
import { makeDispatcher, BESPOKE } from './dispatch.js'
import { leftId, toldId } from './membership.js'
import { keyPair } from '../mailbox/keys.js'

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
 * @property {Array<{ epoch: number, stamp: number, entropy: Uint8Array }> | null} [epochs]  Rotation epochs to prime the keyring with (delivered at join).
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
 * @typedef {{ status: 'member' | 'removed' | 'left', by: string | null, keys: { removed: Uint8Array[], standing: Uint8Array[] } }} Membership  How a member stands, read with her row.
 * @typedef {{ data: Row | null }} SingleResult
 * @typedef {{ data: Row[], total: number | null, size: number }} ListResult  `total` is null when a limited read skipped the full count — pass `{ total: true }` to force it.
 * @typedef {{ id?: string, index?: number, gt?: string, gte?: string, lt?: string, lte?: string, reverse?: boolean, limit?: number, search?: string, fields?: string[], total?: boolean }} Query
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
 * @property {(ref: string | { name: string }, row: Record<string, unknown>) => Promise<SingleResult>} set
 * @property {(ref: string | { name: string }, id?: string) => Promise<void>} del
 * @typedef {(ctx: HookContext) => unknown} HookFn
 */

/**
 * Multi-writer database built on Autobee + HyperDB.
 */
export class Database extends ReadyResource {
  /** @private @type {Replica} */
  _replica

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
    /** @private */
    this._writes = new Set()
    this.namespace = opts.namespace || NAMESPACE
    this.encryptionKey = copyKey(opts.encryptionKey)
    this.keyring = new Keyring()
    if (opts.epochs) {
      for (const entry of opts.epochs) this.keyring.add(entry.stamp, entry.entropy, entry.epoch)
    }
    /** @private */
    this._delivered = !!opts.epochs?.length
    this.rotation = new Rotation(this)
    this.keyring.onmiss = (stamp) => this.rotation.meet(stamp)
    this.key = opts.key ? b4a.from(hid.decode(opts.key)) : null
    this.pinned = opts.pinned === true
    this.root = opts.root === true
    this.push = opts.push === true
    /** @private @type {Map<string, { name: string, kind: string, verb: string, col: string, meta: Record<string, unknown> }>} */
    this._refMap = buildRefs(this.ns, this.refs)
    /** @private @type {Map<string, { op: string, name: string, touch: string, push?: string }>} */
    this._opInfo = new Map()
    /** @private @type {Map<string | symbol, { rows: ReturnType<typeof import('./rows.js').liveList>, watchers: number }>} */
    this._lists = new Map()
    this.keyPair = opts.keyPair ? copyPair(opts.keyPair) : Identity.randomKeyPair()
    if (b4a.equals(this.keyPair.publicKey, this.identity.device.publicKey)) {
      throw CeroError.INVALID('the device keypair is never a writer — mint one')
    }

    /** @private */
    this._onerror = opts.onerror || ((err) => console.error(err))
    /** @private */
    this._room = keyPair(this.encryptionKey)
    this._replica = new Replica(this)
    this.dispatcher = null
    /** @private @type {string | null} */
    this._writerId = null
    /** @private */
    this._txChain = null

    /** @private */
    this._hooks = new Map()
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
    return this._replica.known
  }
  /** @returns {boolean} whether the bee accepts local writes */
  get writable() {
    return this._replica.writable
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
    return this._replica.pushing !== null
  }

  /** @private */
  async _open() {
    await this.store.ready()
    await this.identity.ready()
    if (this.network) await this.network.ready()
    this.dispatcher = makeDispatcher(this)
    try {
      await this._replica.open()
    } catch (err) {
      await this._close().catch(safetyCatch)
      throw err
    }
  }

  /** @private */
  async _close() {
    this.rotation.close()
    await this._replica.close()
  }

  get bee() {
    return this._replica.bee
  }

  /**
   * `true` ranks this database as just touched, `false` ranks it last: it keeps its slot on the
   * swarm only while one is spare, until the next update lands in it.
   *
   * @param {boolean} active
   */
  setActive(active) {
    this._replica.setActive(active)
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
    return this._hook('before', op, hook)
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
    return this._hook('after', op, hook)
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
    const input = queries.clone(row)
    const save = () => this._merge(name, input, { merge: false })
    return { data: await (this.txQueue ? this._enqueue(save) : save()) }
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
    const input = queries.clone(row)
    const merged = await this._enqueue(() => this._merge(name, input, opts))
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
    const key = ref.kind === SINGLE ? '' : id
    const remove = async () => {
      await this.write([[`del-${ref.verb}`, { id: key }]])
      this._staged?.set(`${name}:${key}`, null)
    }
    return this.txQueue ? this._enqueue(remove) : remove()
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
    if (this.refs[op]?.kind === ACTION && !this._hooks.get(op)?.after.length) {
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
    batch._txChain = null
    batch._staged = new Map()
    try {
      let result
      try {
        result = await callback(batch)
      } finally {
        batch.spent = true
      }
      if (batch.txQueue.length) await this._enqueue(() => this.write(batch.txQueue))
      return result
    } catch (err) {
      if (this.closing || this.closed) throw CeroError.CLOSED('Database')
      throw err
    }
  }

  /** @private */
  _enqueue(write) {
    this._txChain = inTurn(this._txChain, write)
    return this._txChain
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
    ops = queries.clone(ops)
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
      const busy = this._replica.rebuilding || (!queued && this.rotation.carrying)
      if (!busy) break
      await busy
    }
    this.guard()
    return track(this._writes, this._commit(ops))
  }

  /** @private */
  async _commit(ops) {
    await this.bee.updated()
    const optimistic = !this.bee.writable && seatless(ops, this.identity.id)
    if (!this.bee.writable && !optimistic) throw CeroError.NOT_WRITABLE('Database')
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
      await this._replica.append(wrapped, ops, optimistic)
      return stamp
    } catch (err) {
      if (this.closing || this.closed) throw CeroError.CLOSED('Database')
      throw err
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
    while (this._replica.rebuilding) await this._replica.rebuilding
    return this._read(this.view, name, query, this._lists)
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
   * A member as this device has seen her: her row, with `status`, `'member'`, `'removed'` by another member or
   * `'left'` on her own, with `by`, who removed her, and with `keys`, the device keys her devices reported here
   * as `removed` and `standing`, 32 bytes each. One removed or gone has no row left: `id` alone. Null for one
   * who never was a member, or whose going has not reached this device.
   *
   * @param {string} memberId
   * @returns {Promise<(Row & Membership) | null>}
   */
  async getMember(memberId) {
    this.guard()
    const { data: row } = await this.get('members', memberId)
    const out = row ? null : await this._vget(REMOVALS, memberId)
    const left = row || out ? null : await this._vget(REMOVALS, leftId(memberId))
    if (!row && !out && !left) return null
    const told = await this._vget(REMOVALS, toldId(memberId))
    const keys = { removed: keysOf(told?.removed), standing: keysOf(told?.standing) }
    const status = row ? 'member' : out ? 'removed' : 'left'
    return { ...(row ?? { id: memberId }), status, by: out?.by ?? null, keys }
  }

  /**
   * The keys this database holds as removed, 32 bytes each: a device's own, and a removed member's identity.
   *
   * @returns {Promise<Uint8Array[]>}
   */
  async getRemovedKeys() {
    this.guard()
    const removed = await this.view.find(`@${this.ns}/${REMOVALS}`, {}).toArray()
    return removed.filter((row) => !row.id.includes(':')).map((row) => hid.decode(row.id))
  }

  /**
   * Resolves true once another device or a mirror holds every block this device wrote. With `applied`, once a
   * device seated here, other than this one and those whose keys are in `except`, wrote a node this view
   * applied with every block this device wrote in its causal past: a peer that only holds those blocks may be
   * a removed device, which passes them on to no one. False when `timeout` ends first; 0 is no limit.
   *
   * @param {{ applied?: boolean, except?: Uint8Array[], timeout?: number }} [opts]
   * @returns {Promise<boolean>}
   */
  waitHeld(opts) {
    return this._replica.waitHeld(opts)
  }

  /** @private */
  _read(view, name, query, lists) {
    return rows.get(view, this.ref(name), query, lists)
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
    return rows.watch(this, this.ref(name), queries.clone(query), this._lists)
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
    const where = queries.clone(query)
    let matches
    let at = null
    return follow(
      (mark) => this.onUpdate(name, mark),
      async () => {
        if (matches === undefined) matches = queries.matcher(where)
        const { view } = this
        const snapshot = view.snapshot()
        const head = view.engine.head()
        const reset =
          at === null || at.view !== view || head === null || !b4a.equals(at.head.key, head.key)
        try {
          const changes = await rows.diff(snapshot, col, reset ? null : at.head, matches, false)
          at = head && { head, view }
          return reset || changes.length ? { changes: queries.clone(changes), reset } : null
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
    while (this._replica.rebuilding) await this._replica.rebuilding
    const { col } = this.ref(name)
    const pointKey = `cero/since/${mark}`
    const { local } = this.bee
    const snapshot = this.view.snapshot()
    const head = this.view.engine.head()
    try {
      const from = tryDecode(point, await local.getUserData(pointKey))
      const told = from ? await rows.diff(snapshot, col, from, null, true) : null
      const changes = told ?? (await rows.diff(snapshot, col, null, null, false))
      if (changes.length) await local.setUserData(pointKey, null)
      return {
        changes: queries.clone(changes),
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
    if (!epochs.length) return
    epochs = queries.clone(epochs)
    const known = new Map((await this.rotation._epochs()).map((row) => [row.stamp, row]))
    let added = false
    for (const entry of epochs) {
      if (entry.entropy?.byteLength !== 32) continue
      const row = known.get(entry.stamp)
      if (!row) this.rotation.keep(entry, from)
      if (!row?.commit || this.rotation.getSecret(row)) continue
      if (!b4a.equals(crypto.hash(entry.entropy), row.commit)) continue
      this.keyring.add(entry.stamp, entry.entropy, entry.epoch)
      added = true
    }
    if (!added) return
    await this.rotation.pick()
    await this.rotation._save()
  }

  /**
   * How this database stands on this device: `writable`, `behind`, how many versions this release is behind
   * what it applied, `version`, `epoch`, the key it writes under, and `owed`, whether this device asked for
   * keys it lacks and its ask still stands.
   *
   * @returns {Promise<{ writable: boolean, behind: number, version: number, epoch: number, owed: boolean }>}
   */
  async getStatus() {
    this.guard()
    while (this._replica.rebuilding) await this._replica.rebuilding
    const [version, request] = await Promise.all([
      this.dispatcher.version(this.view),
      this._vget(ASKS, this._writerId)
    ])
    const { current, seqs } = this.keyring
    const epoch = (current && seqs.get(current)) || 0
    return { writable: this.writable, behind: this.behind || 0, version, epoch, owed: !!request }
  }

  /**
   * @returns {Promise<boolean>} Whether every device this database removed is out of the key this
   * device writes under: no rotation is owed, and this device holds the newest key.
   */
  async hasRotated() {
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
  _hook(phase, op, hook) {
    if (typeof hook !== 'function') throw CeroError.INVALID('hook fn must be a function')
    const run = (ctx) => {
      this._hooking++
      try {
        return hook(ctx)
      } finally {
        this._hooking--
      }
    }
    // A write keeps the hooks it started with, even if a rule unregisters itself.
    const current = this._hooks.get(op) ?? { before: [], after: [] }
    this._hooks.set(op, { ...current, [phase]: [...current[phase], run] })
    return () => {
      const active = this._hooks.get(op)
      if (!active?.[phase].includes(run)) return
      const next = { ...active, [phase]: active[phase].filter((fn) => fn !== run) }
      if (next.before.length || next.after.length) this._hooks.set(op, next)
      else this._hooks.delete(op)
    }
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
      const decoded = decodedOps[i]
      const info = this._opInfo.get(decoded.name)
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
    if (!merge && ref.kind === SINGLE) {
      throw CeroError.INVALID(`${name} is a single: write it with set`)
    }
    checkFields(name, ref.meta, row)
    const id = ref.kind === SINGLE ? '' : row?.id || null
    let existing = id === null ? null : this._staged?.get(`${name}:${id}`)
    if (existing === undefined) existing = (await this.get(name, id || undefined)).data
    if (!upsert && !existing) return null
    const stored = prepareRow(ref, row, existing, merge)
    // The first author comes from the signed operation, never from the submitted row.
    if (ref.meta.authored) {
      delete stored.createdBy
      delete stored.updatedBy
    }
    const adds = !merge || (ref.kind === COLLECTION && upsert && !BESPOKE.has(ref.verb))
    const op = `${adds ? 'add' : 'set'}-${ref.verb}`
    let payload = stored
    if (merge && ref.verb === 'member' && !('role' in row)) {
      payload = { ...stored, role: '' }
    } else if (merge && ref.verb === 'handle' && !('status' in row)) {
      payload = { ...stored, status: null }
    }
    await this.write([[op, payload]])
    if (!this.txQueue) return stored
    if (ref.meta.authored) {
      stored.index = existing?.index ?? null
      stored.createdBy = existing?.createdBy ?? this.identity.id
      stored.updatedBy = this.identity.id
    }
    this._staged.set(`${name}:${id ?? stored.id}`, stored)
    return queries.clone(stored)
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
  async _dryRun(ops) {
    const tx = this.view.transaction()
    const host = DRY_HOST[this.bee.system.isGenesis() ? 1 : 0]
    const ts = Math.max(Date.now(), this.bee.system.timestamp || 0)
    const wrapped = []
    let stamp = 0
    let knownVersion = this._dbVersion
    let baseView = this.view
    const onAuthDirty = () => {
      baseView = null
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
          baseView,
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
      await tx.close().catch(safetyCatch)
    }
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
    // A sibling can spend the invite while this writer is admitted through their membership.
    if (refusal.reason === 'spent') {
      const device = await this._vget('devices', this._writerId)
      if (device?.memberId === this.identity.id) return
    }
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
