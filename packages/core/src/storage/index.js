import fs from 'fs'
import Hypercore from 'hypercore'
import HypercoreStorage from 'hypercore-storage'
import Corestore from 'corestore'
import Hyperbee2 from 'hyperbee2'
import HyperDB from 'hyperdb'
import ReadyResource from 'ready-resource'

import { ROCKS, BEE, SINGLE, WRITE_BUFFER } from '../lib/constants.js'
import { buildRefs, prepareRow, resolveRef } from '../lib/refs.js'
import { byId, equalFields, idRange, clone, readById, readList, windowed } from '../lib/query.js'
import { subscribe, checkFields, inTurn } from '../lib/utils.js'
import { CeroError } from '../lib/errors.js'

Hypercore.enable(Hypercore.SMALL_WANTS)

/**
 * @typedef {object} StorageOpts
 * @property {string} [dir]  Where it lives on disk; required without a `root` or a `store`.
 * @property {{ database: object, meta?: { ns?: string, refs?: Record<string, { kind?: string }> } }} spec
 * @property {'rocks' | 'bee'} backend
 * @property {import('hypercore-storage')} [root]  Pre-existing HypercoreStorage to reuse.
 * @property {import('corestore')} [store]         Pre-existing Corestore to reuse.
 * @property {Uint8Array} [storageKey]  32-byte key encrypting the backing core at rest (bee backend only).
 *
 * @typedef {{ name: string, kind: string, verb: string, col: string, meta: { kind?: string } }} Ref
 * @typedef {import('../database/index.js').Row} Row
 * @typedef {import('../database/index.js').SingleResult} SingleResult
 * @typedef {import('../database/index.js').ListResult} ListResult
 */

/**
 * Local, single-writer storage. Backed by either RocksDB (`rocks`) or a Hyperbee2 on top of
 * corestore (`bee`).
 */
export class Storage extends ReadyResource {
  /** @param {StorageOpts} opts */
  constructor({ dir, spec, backend, root, store, storageKey } = {}) {
    super()
    if (!root && !store && (typeof dir !== 'string' || !dir)) {
      throw CeroError.REQUIRED('dir, root, or store')
    }
    if (!spec?.database) throw CeroError.REQUIRED('spec.database')
    if (backend !== ROCKS && backend !== BEE) {
      throw CeroError.INVALID('backend must be "rocks" or "bee"')
    }
    if (storageKey && backend === ROCKS) {
      throw CeroError.INVALID('storageKey requires the bee backend')
    }
    if (storageKey && storageKey.byteLength !== 32) {
      throw CeroError.INVALID('storageKey must be 32 bytes')
    }

    this.dir = dir
    this.spec = spec
    this.backend = backend
    this.storageKey = storageKey || null
    this.ns = spec.meta?.ns || 'cero'
    this.refs = spec.meta?.refs || {}
    /** @private @type {Map<string, Ref>} */
    this._refMap = buildRefs(this.ns, this.refs)
    /** @private */
    this._cf = `${this.ns}/local`
    /** @private */
    this._ownsRoot = !root && !store
    /** @private */
    this._ownsStore = !store
    /** @type {import('hypercore-storage') | null} */
    this.root = root || null
    /** @type {import('corestore') | null} */
    this.store = store || null
    /** @type {import('hyperdb') | null} */
    this.db = null
    /** @private */
    this._writing = null
  }

  /** @private */
  async _open() {
    if (this._ownsRoot) {
      this.root = new HypercoreStorage(this.dir, {
        columnFamilies: [this._cf],
        writeBufferSize: WRITE_BUFFER
      })
      await this.root.ready()
      await fs.promises.chmod(this.dir, 0o700)
    }
    if (this._ownsStore) {
      this.store = new Corestore(this.root, { manifestVersion: 2 })
      await this.store.ready()
    }
    if (this.backend === ROCKS) {
      if (!this.root) {
        throw CeroError.INVALID('rocks backend requires a root storage, not store-only')
      }
      this.db = HyperDB.rocks(this.root.rocks.columnFamily(this._cf), this.spec.database)
    } else {
      const session = this.store.session()
      const core = session.get({ name: 'local', encryption: this.storageKey })
      const bee = new Hyperbee2(session, { core, encryption: this.storageKey, autoUpdate: true })
      this.db = HyperDB.bee(bee, this.spec.database, { autoUpdate: true })
    }
    await this.db.ready()
  }

  /** @private */
  async _close() {
    if (this.db) {
      await this._writing
      await this.db.flush?.()
      await this.db.close()
      this.db = null
    }
    if (this._ownsStore && this.store) {
      await this.store.close()
      this.store = null
    }
    if (this._ownsRoot && this.root) {
      await this.root.close()
      this.root = null
    }
  }

  /**
   * Pause the store under it, and with it everything else on that store. Rows are kept.
   *
   * @returns {Promise<void>}
   */
  async suspend() {
    this._guard()
    await this.store.suspend()
  }

  /**
   * Resume a suspended store.
   *
   * @returns {Promise<void>}
   */
  async resume() {
    this._guard()
    await this.store.resume()
  }

  /**
   * Insert (or overwrite by id) a row, stamping `id`/`createdAt`/`updatedAt`.
   *
   * @param {string} name
   * @param {Record<string, unknown>} row
   * @returns {Promise<SingleResult>}
   */
  async put(name, row) {
    this._guard()
    const ref = resolveRef(this._refMap, name)
    if (ref.kind === SINGLE) throw CeroError.INVALID(`${name} is a single: write it with set`)
    return this._save(ref, row, true, false)
  }

  /**
   * Upsert by merging with the existing row, preserving `createdAt`.
   *
   * @param {string} name
   * @param {Record<string, unknown>} row
   * @param {{ upsert?: boolean }} [opts]
   * @returns {Promise<SingleResult | null>}
   */
  async set(name, row, { upsert = true } = {}) {
    this._guard()
    return this._save(resolveRef(this._refMap, name), row, upsert, true)
  }

  /**
   * @param {Ref} ref
   * @param {Record<string, unknown>} row
   * @param {boolean} upsert  False writes nothing where no row stands.
   * @param {boolean} merge   Merge over the row that stands, or replace it.
   * @returns {Promise<SingleResult | null>}
   * @private
   */
  _save(ref, row, upsert, merge) {
    checkFields(ref.name, ref.meta, row)
    const input = clone(row)
    // Queue the read with the write so a merge sees all earlier inserts and deletes.
    return this._enqueue(async () => {
      const existing = await this._read(ref, input?.id)
      if (!upsert && !existing) return null
      const stored = prepareRow(ref, input, existing, merge)
      await this.db.insert(ref.col, stored)
      return { data: clone(stored) }
    })
  }

  /**
   * Delete by id (collection) or wipe the whole single-row table.
   *
   * @param {string} name
   * @param {string} [id]
   * @returns {Promise<void>}
   */
  async del(name, id) {
    this._guard()
    const { col } = resolveRef(this._refMap, name)
    await this._enqueue(() => this.db.delete(col, id != null ? { id } : {}))
  }

  /**
   * Read a row. With no `query`: list all (collection) or fetch the one
   * record (single). With a string id: fetch that specific row.
   *
   * @param {string} name
   * @param {string | Record<string, unknown>} [query]
   * @returns {Promise<SingleResult | ListResult>}
   */
  async get(name, query) {
    this._guard()
    const ref = resolveRef(this._refMap, name)
    const { kind, col } = ref
    if (kind === SINGLE) return { data: clone(await this._read(ref)) }
    if (byId(query)) return readById(this.db, col, query, query.limit ?? undefined)

    const { reverse, limit, total = false, ...where } = query ?? {}
    const page = { reverse: !!reverse, limit: limit ?? undefined, total }
    const filtered = where.search || equalFields(where).length
    const range = idRange(where, filtered)
    const plan = filtered
      ? { path: col, range, rest: { ...where, ...page } }
      : windowed(col, range, page)
    return readList(this.db, plan)
  }

  /**
   * Live snapshot stream — re-emits the latest `get()` result on every
   * underlying mutation. Destroy the stream to stop watching.
   *
   * @param {string} name
   * @param {Record<string, unknown>} [query]
   * @returns {import('streamx').Readable}
   */
  watch(name, query) {
    this._guard()
    resolveRef(this._refMap, name)
    query = clone(query)
    const { db } = this
    return subscribe({
      get: () => this.get(name, query),
      watch: (onchange) => {
        db.watch(onchange)
        return () => db.unwatch(onchange)
      }
    })
  }

  /** @private */
  _guard() {
    if (this.closing || this.closed) throw CeroError.CLOSED('Storage')
    if (!this.db) throw CeroError.NOT_READY('Storage', 'storage')
  }

  /** @private */
  _read({ kind, col }, id) {
    if (kind === SINGLE) return this.db.get(col, {})
    return id == null ? null : this.db.get(col, { id })
  }

  /** @private */
  _enqueue(write) {
    const pending = inTurn(this._writing, async () => {
      try {
        const result = await write()
        if (this.db.updated()) await this.db.flush()
        return result
      } catch (err) {
        this._guard()
        throw err
      }
    })
    // Keep only a completion signal, so a large result can be collected after the caller drops it.
    this._writing = pending.then(
      () => {},
      () => {}
    )
    return pending
  }
}
