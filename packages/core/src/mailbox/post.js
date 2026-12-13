import ReadyResource from 'ready-resource'
import safetyCatch from 'safety-catch'
import crypto from 'hypercore-crypto'
import b4a from 'b4a'

/**
 * One sealed message on its way to an address: written to a fresh core, announced to peers
 * receiving at the address, and deposited on `mirrors` for an owner who is offline.
 * `delivered` resolves once it is stored, by the owner or by a mirror holding it for them.
 * Given a `core` instead, it announces that core as it is; given a `name`, the core is the
 * store's core of that name, and a message it already holds is not written twice. `sealed` says
 * the message is sealed to the address already.
 */
export class Post extends ReadyResource {
  /**
   * @param {{ network: import('../network/index.js').Network, address: Uint8Array, message: Uint8Array | null, mirrors?: Uint8Array[], core?: import('hypercore'), name?: string, sealed?: boolean }} opts
   */
  constructor({ network, address, message, mirrors = [], core = null, name, sealed = false }) {
    super()
    this.network = network
    this.address = address
    this.message = message && !sealed ? crypto.encrypt(message, address) : message
    this.mirrors = mirrors
    this.name = name || b4a.toHex(crypto.randomBytes(32))
    /** @type {Promise<void>} */
    this.delivered = new Promise((resolve) => {
      /** @private */
      this._ondelivered = resolve
    })
    /** @private */
    this._core = core
    /** @private */
    this._session = null
    /** @private */
    this._discovery = null
  }

  /** @private */
  async _open() {
    const { network, address } = this
    const core = this._core || network.store.get({ name: this.name })
    this._core = core
    await core.ready()
    if (this.message && core.length === 0) await core.append(this.message)
    const held = () => core.remoteContiguousLength >= core.length && this._ondelivered()
    core.on('remote-contiguous-length', held)
    held()

    const discoveryKey = crypto.discoveryKey(address)
    const entries = [{ key: core.key, length: core.length }]
    const session = network.wakeup.session(address, {
      discoveryKey,
      onpeeractive: (peer) => session.announce(peer, entries),
      onlookup: (request, peer) => session.announce(peer, entries)
    })
    this._session = session
    for (const peer of session.peers) if (peer.active) session.announce(peer, entries)
    this._discovery = network.join(discoveryKey)
    if (this.mirrors.length) {
      network.peering().addCoreBackground(core, {
        keys: this.mirrors,
        pick: this.mirrors.length,
        referrer: address
      })
    }
  }

  async wait() {
    await this.ready()
    await this.delivered
  }

  /** The key of the core it travels in, once opened. */
  get key() {
    return this._core?.key ?? null
  }

  /** @private */
  async _close() {
    this._session?.destroy()
    this._discovery?.destroy().catch(safetyCatch)
    await this._core?.close()
  }
}
