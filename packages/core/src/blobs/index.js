import Hyperblobs from 'hyperblobs'
import ReadyResource from 'ready-resource'
import b4a from 'b4a'
import { pipelinePromise } from 'streamx'

import { NAMESPACE } from '../lib/constants.js'
import { copyKey } from '../lib/secret.js'
import { CeroError } from '../lib/errors.js'
import { encodeId, decodeId } from './codec.js'

const NS = `${NAMESPACE}/blobs`

/**
 * @typedef {object} BlobsOpts
 * @property {object} store                                           Corestore (or compatible) used to host the blob core.
 * @property {import('../network/index.js').Network} [network]        Optional network on this store: the core rides its connections and mirrors.
 * @property {Uint8Array} [key]                                       Pre-existing blob core key — joins an existing blob feed.
 * @property {Uint8Array} encryptionKey                               Encrypts the core.
 * @property {string} [name]                                          Core name in the store when no `key` is given; `blobs` by default.
 *
 * @typedef {import('./codec.js').RawBlobId} RawBlobId
 */

/** Thin wrapper over a single Hyperblobs core; deals only in raw blobIds. */
export class Blobs extends ReadyResource {
  /** @param {BlobsOpts} [opts] */
  constructor({ store, network, key, encryptionKey, name } = {}) {
    super()
    if (!store) throw CeroError.REQUIRED('store')
    if (!encryptionKey) throw CeroError.REQUIRED('encryptionKey')
    if (network && !network.replicates(store)) {
      throw CeroError.INVALID("store must be the network's store or a session of it")
    }

    this.store = store
    this.network = network || null
    this.encryptionKey = copyKey(encryptionKey)
    this.name = name || 'blobs'

    /** @private */
    this._coreKey = key ? b4a.from(key) : null
    /** @private */
    this._ns = null
    /** @type {import('hypercore') | null} */
    this.core = null
    /** @type {import('hyperblobs') | null} */
    this.hyperblobs = null
  }

  /**
   * Canonical z32 id of the underlying core (null until ready).
   *
   * @returns {string | null}
   */
  get id() {
    return this.core?.id ?? null
  }

  /**
   * Public key of the underlying core.
   *
   * @returns {Uint8Array | null}
   */
  get key() {
    return this.core?.key ?? null
  }

  /**
   * Discovery key derived from the core key, used for swarm topics.
   *
   * @returns {Uint8Array | null}
   */
  get discoveryKey() {
    return this.core?.discoveryKey ?? null
  }

  /** @private */
  async _open() {
    await this.store.ready()
    if (this.network) await this.network.ready()

    const opts = { encryptionKey: this.encryptionKey }
    if (this._coreKey) opts.key = this._coreKey
    else opts.name = this.name

    this._ns = this.store.namespace(NS)
    try {
      this.core = this._ns.get(opts)
      this.hyperblobs = new Hyperblobs(this.core)
      await this.hyperblobs.ready()
      this.network?.attach(this.core)
    } catch (err) {
      await this._close()
      throw err
    }
  }

  /** @private */
  async _close() {
    await this._ns?.close()
  }

  /**
   * Store a buffer or readable stream, returning its raw hyperblobs blobId.
   *
   * @param {Uint8Array | import('streamx').Readable} input
   * @returns {Promise<RawBlobId>}
   */
  async put(input) {
    this._guard()
    if (input == null) throw CeroError.REQUIRED('input')
    if (b4a.isBuffer(input)) return this.hyperblobs.put(b4a.from(input))
    if (typeof input.pipe !== 'function' || typeof input.on !== 'function') {
      throw CeroError.INVALID('input must be a buffer or a Readable stream')
    }
    const output = this.hyperblobs.createWriteStream()
    await pipelinePromise(input, output)
    return output.id
  }

  /**
   * Resolve the blob bytes for a raw blobId. Fetches from peers if not local.
   *
   * @param {RawBlobId} blobId
   * @param {object} [opts]
   * @returns {Promise<Uint8Array>}
   */
  async get(blobId, opts) {
    this._guard()
    return this.hyperblobs.get(blobId, opts)
  }

  /**
   * Streaming counterpart of `get` — a Readable over the blob bytes.
   *
   * @param {RawBlobId} blobId
   * @param {object} [opts]
   * @returns {import('streamx').Readable}
   */
  createReadStream(blobId, opts) {
    this._guard()
    return this.hyperblobs.createReadStream(blobId, opts)
  }

  /**
   * Clear the blocks backing a raw blobId from the local core.
   *
   * @param {RawBlobId} blobId
   * @returns {Promise<void>}
   */
  async clear(blobId) {
    this._guard()
    await this.hyperblobs.clear(blobId)
  }

  /** @private */
  _guard() {
    if (this.closed) throw CeroError.CLOSED('Blobs')
    if (!this.opened) throw CeroError.NOT_READY('Blobs', 'blobs')
  }
}

export { encodeId, decodeId }
