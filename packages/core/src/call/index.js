import ReadyResource from 'ready-resource'
import b4a from 'b4a'

import { CeroError } from '../lib/errors.js'
import { Peers, toId } from './peers.js'
import { Bridge, encode } from './bridge.js'

export { Peers, Bridge }

/**
 * @typedef {object} CallOpts
 * @property {import('hyperdht')} dht  The DHT to connect on, the network's.
 * @property {{ publicKey: Uint8Array, secretKey: Uint8Array }} keyPair  This device's call key pair: the key the others hold.
 * @property {string | Uint8Array} id  Names the call on every device in it.
 * @property {Array<string | Uint8Array> | null} [relayThrough]  Blind relay keys, the network's.
 */

/**
 * The media transport of one call: a connection to each device in it and, over each, a local port
 * for the app's WebRTC to send to. Events: `'peer'(key, port)` when a device's port opens or
 * changes, also for the ones already open when a listener is added; `'peer-close'(key)` once no
 * connection to it is open or opening; `'signal'(key, { type, sdp })`; `'level'(key, level)`.
 */
export class Call extends ReadyResource {
  /** @param {CallOpts} opts */
  constructor({ dht, keyPair, id, relayThrough } = /** @type {CallOpts} */ ({})) {
    super()
    if (!id) throw CeroError.REQUIRED('id')
    /** @private */
    this._peers = new Peers(dht, keyPair, { relayThrough })
    /** @type {import('hyperdht')} */
    this.dht = dht
    this.id = typeof id === 'string' ? b4a.from(id) : id
    /** @type {Map<string, number>} The local port of each device, by key in hex, from its `'peer'` to its `'peer-close'`. */
    this.peers = new Map()
    /** @private @type {Map<Bridge, string>} Oldest first. */
    this._bridges = new Map()
    /** @private */
    this._level = 0
    this._peers.on('connection', (stream) => this._bridge(stream))
    this._peers.on('gone', (id) => this._announce(id))
    this.on('newListener', (event, fn) => event === 'peer' && this._replay(fn))
  }

  /** @returns {Map<string, import('@hyperswarm/secret-stream')>} The open connection to each device. */
  get connections() {
    return this._peers.connections
  }

  /** @private */
  async _open() {
    await this._peers.ready()
  }

  /** @private */
  async _close() {
    const bridges = [...this._bridges.keys()]
    await this._peers.close()
    await Promise.all(bridges.map((bridge) => bridge.close()))
  }

  /**
   * The devices to hold: the call's other participants, by their call keys.
   *
   * @param {Array<string | Uint8Array>} keys
   * @returns {void}
   */
  set(keys) {
    this._peers.set(keys)
  }

  /**
   * Send a WebRTC description to a device, on its newest connection; dropped when there is none.
   *
   * @param {string | Uint8Array} key
   * @param {{ type: 'offer' | 'answer', sdp: string }} signal
   * @returns {void}
   */
  signal(key, signal) {
    const bridge = this._current(key)
    if (bridge) bridge.signal(signal)
    else encode(signal) // one that is no description throws, whether or not it would be sent
  }

  /**
   * Tell every device how loud this one speaks, and each that connects later.
   *
   * @param {number} level
   * @returns {void}
   */
  level(level) {
    this._level = level
    for (const bridge of this._bridges.keys()) bridge.level(level)
  }

  /** @returns {Promise<void>} */
  suspend() {
    return this._peers.suspend()
  }

  /** @returns {Promise<void>} */
  resume() {
    return this._peers.resume()
  }

  /** @private */
  _bridge(stream) {
    const id = b4a.toString(stream.remotePublicKey, 'hex')
    const bridge = new Bridge(stream, { id: this.id, udx: this.dht.udx })
    this._bridges.set(bridge, id)
    bridge.on('open', () => {
      this._announce(id)
      if (this._level) bridge.level(this._level)
    })
    bridge.on('signal', (data) => this._heard(bridge, id, data))
    bridge.on('level', (level) => this.emit('level', id, level))
    bridge.on('close', () => {
      this._bridges.delete(bridge)
      this._announce(id)
    })
  }

  // a connection another took over from carries nothing more: what comes on it late is for the
  // WebRTC made over it, which both sides let go
  /** @private */
  _heard(bridge, id, data) {
    if (this.peers.get(id) === bridge.port) this.emit('signal', id, data)
  }

  /** @private */
  _current(key) {
    const id = toId(key)
    return this._newest(id, true) || this._newest(id, false)
  }

  /** @private */
  _newest(id, open) {
    let found = null
    for (const [bridge, key] of this._bridges) {
      if (key === id && (bridge.opened || !open)) found = bridge
    }
    return found
  }

  // a connection still opening keeps the device on its last port: it opens, or closes within its own
  // timeouts and the 3 s the hello has
  /** @private */
  _announce(id) {
    let port = this._newest(id, true)?.port
    if (port === undefined && (this._newest(id, false) || this._peers.connecting(id))) {
      port = this.peers.get(id)
    }
    if (port === this.peers.get(id)) return
    if (port === undefined) {
      this.peers.delete(id)
      this.emit('peer-close', id)
    } else {
      this.peers.set(id, port)
      this.emit('peer', id, port)
    }
  }

  /** @private */
  _replay(fn) {
    for (const [id, port] of this.peers) queueMicrotask(() => fn(id, port))
  }
}
