import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import safetyCatch from 'safety-catch'
import { blobEpochKey } from '@cero-base/core/database/encryption'
import { CeroError } from '@cero-base/core/errors'
import { Blobs } from '@cero-base/core/blobs'
import { FileServer } from '@cero-base/core/blobs/server'
import { decodeId, servedType } from '@cero-base/core/blobs/codec'

/**
 * @typedef {import('@cero-base/core/database').Database} Database
 * @typedef {import('@cero-base/core/network').Network} Network
 * @typedef {import('@cero-base/core/blobs/codec').RawBlobId} RawBlobId
 *
 * @typedef {object} FilesOpts
 * @property {Database} db                    The handle's database.
 * @property {Network} network
 * @property {Files | null} root              The root's files, null on the root: its keys and its server serve every handle.
 * @property {(err: Error) => void} onerror
 *
 * @typedef {object} FilesSnapshot
 * @property {Record<string, number>} cores   What this handle lent the file server, a core or one file on it, by the stamp of its key.
 * @property {number[]} blobs                 The stamps of the blob stores it has open.
 * @property {number | null} port             The file server's port, on the root once it is built.
 */

/**
 * A handle's files: its blob stores, one per rotation epoch, and the keys it lends the device's file
 * server, which the root's holds.
 */
export class Files {
  /** @param {FilesOpts} opts */
  constructor({ db, network, root, onerror }) {
    /** @private */
    this._db = db
    /** @private */
    this._network = network
    /** @private */
    this._root = root
    /** @private */
    this._onerror = onerror
    // one for the device: the key of every core or file the file server opens
    /** @private @type {Map<string, Uint8Array>} */
    this._keys = root ? root._keys : new Map()
    /** @private @type {FileServer | null} */
    this._server = root
      ? null
      : new FileServer({ store: db.store, resolve: (coreKey, info) => this.resolve(coreKey, info) })
    /** @private @type {Map<number, Blobs>} */
    this._blobs = new Map()
    // what this handle put in the keys, by stamp: its close takes them out
    /** @private @type {Map<string, number>} */
    this._lent = new Map()
    /** @private */
    this._closed = false
  }

  /**
   * The device's file server, the root's on every handle.
   *
   * @returns {FileServer}
   */
  get server() {
    return this._root ? this._root.server : this._server
  }

  /**
   * The blob store new files land in, at the current rotation epoch.
   *
   * @returns {Blobs}
   */
  get blobs() {
    const stamp = this._db.keyring.current
    let blobs = this._blobs.get(stamp)
    if (!blobs) this._blobs.set(stamp, (blobs = this._make(stamp)))
    return blobs
  }

  /**
   * Lend the database's core to the file server, and on the root start serving.
   *
   * @returns {Promise<void>}
   */
  async open() {
    this._lend(b4a.toHex(this._db.key), 0)
    if (!this._root) await this.server.listen()
  }

  /**
   * Take back what this handle lent, then close its blob stores, and on the root the server.
   *
   * @returns {Promise<void>}
   */
  async close() {
    this._closed = true
    for (const entry of this._lent.keys()) this._keys.delete(entry)
    await Promise.all([...this._blobs.values()].map((b) => b.close()))
    await this._server?.close()
    this._server = null
  }

  /**
   * A file's url on this device's file server.
   *
   * @param {string} id
   * @returns {string}
   */
  link(id) {
    return this.server.getLink(id)
  }

  /**
   * The key the file server opens a core with, null for a core nobody here lent.
   *
   * @param {Uint8Array} coreKey
   * @param {{ blob?: RawBlobId, type?: string }} info
   * @returns {{ key: Uint8Array, encryptionKey: Uint8Array } | null}
   */
  resolve(coreKey, info) {
    const keys = this._keys
    const file = (type) => (info.blob ? keys.get(entry(coreKey, info.blob, type)) : undefined)
    // a row typed '' keys its file ahead of one whose type no header carries, served as '' too
    const encryptionKey =
      file(info.type) ?? (info.type ? undefined : file(UNSERVED)) ?? keys.get(b4a.toHex(coreKey))
    if (encryptionKey !== undefined) return { key: coreKey, encryptionKey }
    return null
  }

  /**
   * Lend the file server the key of a file a row names, by the stamp its row carries.
   *
   * @param {string} id
   * @param {number} [stamp]  Looked up in the `files` rows when the row is a file field's.
   */
  register(id, stamp) {
    if (!id) return
    try {
      const { coreKey, blobId, type } = decodeId(id)
      // a core this device keys itself serves every file on it
      if (this._keys.has(b4a.toHex(coreKey))) return
      // a row's stamp keys its own file: a member's row cannot pick the key of another's on the same core
      const file = entry(coreKey, blobId, servedType(type) === type ? type : UNSERVED)
      if (this._keys.has(file)) return
      if (stamp !== undefined) return this._lend(file, stamp)
      this._db
        .get('files', id)
        .then(({ data }) => {
          if (data && !this._closed) this.register(id, data.stamp || 0)
        })
        .catch(safetyCatch)
    } catch {
      // ignore invalid ids
    }
  }

  /**
   * The bytes of a file this handle holds, fetched from a peer when this device lacks them.
   *
   * @param {string} id
   * @returns {Promise<Uint8Array>}
   */
  async bytes(id) {
    const { coreKey, blobId } = decodeId(id)
    const { data } = await this._db.get('files', id)
    const encryptionKey = data && this._key(data.stamp || 0)
    if (!encryptionKey) throw CeroError.UNKNOWN('file', id)
    const blobs = new Blobs({ store: this._db.store, key: coreKey, encryptionKey })
    try {
      await blobs.ready()
      return await blobs.get(blobId)
    } finally {
      await blobs.close()
    }
  }

  /**
   * Plain data: what this handle lent and has open, nothing live.
   *
   * @returns {FilesSnapshot}
   */
  toJSON() {
    return {
      cores: Object.fromEntries(this._lent),
      blobs: [...this._blobs.keys()],
      port: this._server?.port ?? null
    }
  }

  /** @private */
  _make(stamp) {
    const name = stamp ? `blobs-${stamp}` : 'blobs'
    const blobs = new Blobs({
      store: this._db.store,
      network: this._network,
      encryptionKey: this._key(stamp),
      // every handle shares the device's corestore: one core per handle, or its key serves the others
      name: this._root ? `${name}/${hid.encode(this._db.key)}` : name
    })
    blobs.stamp = stamp
    blobs
      .ready()
      .then(() => {
        // a ready() after the close must not lend the key again
        if (!this._closed && blobs.key) this._lend(b4a.toHex(blobs.key), stamp)
      })
      .catch(this._onerror)
    return blobs
  }

  /** @private */
  _lend(entry, stamp) {
    const key = this._key(stamp)
    // an epoch this device lacks: it is not entitled to the core
    if (!key) return
    this._keys.set(entry, key)
    this._lent.set(entry, stamp)
  }

  // base-era cores use the OWNING handle's key, handles have their own
  /** @private */
  _key(stamp) {
    if (!stamp) return this._db.encryptionKey
    const entropy = this._db.keyring.entropy(stamp)
    return entropy ? blobEpochKey(entropy) : null
  }
}

// the entry type of a row whose type no header carries: no file server url builds it
const UNSERVED = '\n'

// a file as its url names it to the file server
function entry(coreKey, { blockOffset, blockLength, byteOffset, byteLength }, type) {
  return [b4a.toHex(coreKey), blockOffset, blockLength, byteOffset, byteLength, type].join('/')
}
