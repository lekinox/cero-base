import ReadyResource from 'ready-resource'
import BlobServer from 'hypercore-blob-server'
import { decodeId, servedType } from './codec.js'

/**
 * @typedef {{ key: Buffer, encryptionKey: Buffer | null }} Resolved
 */

/**
 * HTTP server that turns a string file id into a renderable localhost URL. It listens once ready.
 */
export class FileServer extends ReadyResource {
  /**
   * @param {object} opts
   * @param {import('corestore')} opts.store
   * @param {(coreKey: Buffer, info: object) => Resolved | null | Promise<Resolved | null>} opts.resolve
   */
  constructor({ store, resolve }) {
    super()
    this.resolve = resolve
    /** @type {import('hypercore-blob-server')} */
    this.server = new BlobServer(store.session(), {
      resolve: (key, info) => this.resolve(key, info)
    })
  }

  /** @returns {number} */
  get port() {
    return this.server.port
  }

  /** @private */
  async _open() {
    await this.server.listen()
  }

  /**
   * Build a renderable localhost URL for a string file id.
   *
   * @param {string} id
   * @returns {string}
   */
  getLink(id) {
    const { coreKey, blobId, type } = decodeId(id)
    return this.server.getLink(coreKey, { blob: blobId, type: servedType(type) })
  }

  /** @private */
  async _close() {
    await this.server.close()
  }
}
