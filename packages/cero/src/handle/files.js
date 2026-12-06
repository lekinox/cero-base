import b4a from 'b4a'
import safetyCatch from 'safety-catch'
import { blobEpochKey } from '@cero-base/core/database/encryption'
import { CeroError } from '@cero-base/core/errors'
import { Blobs } from '@cero-base/core/blobs'
import { decodeId, servedType } from '@cero-base/core/blobs/codec'

export const files = {
  // a file's url on this device's file server, for the rows that name it
  /** @private */
  _link(id) {
    return this.root.fileServer.getLink(id)
  },

  /**
   * @param {Uint8Array} coreKey
   * @param {object} info
   * @returns {{ key: Uint8Array, encryptionKey: Uint8Array } | null}
   * @private
   */
  _resolveCore(coreKey, info) {
    const keys = this.root._coreKeys
    const file = (type) => (info.blob ? keys.get(fileEntry(coreKey, info.blob, type)) : undefined)
    // a row typed '' keys its file ahead of one whose type no header carries, served as '' too
    const encryptionKey =
      file(info.type) ?? (info.type ? undefined : file(UNSERVED)) ?? keys.get(b4a.toHex(coreKey))
    if (encryptionKey !== undefined) return { key: coreKey, encryptionKey }
    return null
  },

  /** @private */
  _baseBlobs() {
    if (!this._blobs) this._blobs = this._makeBlobs('blobs', this.store.encryptionKey, 0)
    return this._blobs
  },

  /** @private */
  _makeBlobs(name, encryptionKey, stamp) {
    const blobs = new Blobs({
      store: this.store.store,
      network: this.network,
      encryptionKey,
      // every handle shares the device's corestore: one core per handle, or its key serves the others
      name: this.parent ? `${name}/${this.id}` : name
    })
    blobs.stamp = stamp
    blobs
      .ready()
      .then(() => {
        // close prunes _coreKeys first, a late ready() must not re-insert the entry
        if (this.closing || this.closed || !blobs.key) return
        this.root._coreKeys.set(b4a.toHex(blobs.key), encryptionKey)
      })
      .catch(this._onerror)
    return blobs
  },

  /**
   * Remember the blob-core key a file id points at so the file server can open the core.
   *
   * @param {string} id
   * @param {number} [stamp]
   * @private
   */
  _registerBlobCore(id, stamp) {
    if (!id || !this.root?._coreKeys) return
    try {
      // a row's stamp keys its own file: a member's row cannot pick the key of another's on the same core
      const { coreKey, blobId, type } = decodeId(id)
      // a core this device keys itself serves every file on it
      if (this.root._coreKeys.has(b4a.toHex(coreKey))) return
      const entry = fileEntry(coreKey, blobId, servedType(type) === type ? type : UNSERVED)
      if (!this.root._coreKeys.has(entry)) {
        // no stamp on a file-field value, look it up (fire-and-forget, idempotent)
        if (stamp === undefined) {
          this.store
            .get('files', id)
            .then(({ data }) => {
              if (data && !this.closing && !this.closed) this._registerBlobCore(id, data.stamp || 0)
            })
            .catch(safetyCatch)
          return
        }
        const key = this._blobCoreKey(stamp)
        if (!key) return // unknown epoch — this device is not entitled to the core
        this.root._coreKeys.set(entry, key)
      }
      // remember which handle read it, so close prunes the entry
      if (this !== this.root) (this._blobKeys ??= new Set()).add(entry)
    } catch {
      // ignore invalid ids
    }
  },

  /**
   * The bytes of a file this handle holds, fetched from a peer when this device lacks them.
   *
   * @param {string} id
   * @returns {Promise<Uint8Array>}
   * @private
   */
  async _bytes(id) {
    const { coreKey, blobId } = decodeId(id)
    const { data } = await this.store.get('files', id)
    const encryptionKey = data && this._blobCoreKey(data.stamp || 0)
    if (!encryptionKey) throw CeroError.UNKNOWN('file', id)
    const blobs = new Blobs({ store: this.store.store, key: coreKey, encryptionKey })
    try {
      await blobs.ready()
      return await blobs.get(blobId)
    } finally {
      await blobs.close()
    }
  },

  // base-era cores use the OWNING handle's key, handles have their own
  /** @private */
  _blobCoreKey(stamp) {
    if (!stamp) return this.store.encryptionKey
    const entropy = this.store.keyring.entropy(stamp)
    return entropy ? blobEpochKey(entropy) : null
  }
}

// the entry type of a row whose type no header carries: no file server url builds it
const UNSERVED = '\n'

// a file as its url names it to the file server
function fileEntry(coreKey, { blockOffset, blockLength, byteOffset, byteLength }, type) {
  return [b4a.toHex(coreKey), blockOffset, blockLength, byteOffset, byteLength, type].join('/')
}
