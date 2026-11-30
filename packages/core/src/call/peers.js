import ReadyResource from 'ready-resource'
import Protomux from 'protomux'
import b4a from 'b4a'
import safetyCatch from 'safety-catch'
import { decode as decodeKey } from 'hypercore-id-encoding'

import { CeroError } from '../lib/errors.js'
import { getEncoding } from '../lib/spec/index.js'

const KEEP_ALIVE = 1000
const TICK = 500
const IDLE = 3000
const ESTABLISH = 3000
const STABLE = 5000
const RELAY_AFTER = 8000
const RELAY_ATTEMPTS = 3
const BACKOFFS = [500, 1000, 2000]
const JITTER = 250
const VERSION = 1
// no direct path will come, so the next dial goes through a relay
const UNPUNCHABLE = new Set([
  'HOLEPUNCH_ABORTED',
  'HOLEPUNCH_DOUBLE_RANDOMIZED_NATS',
  'CANNOT_HOLEPUNCH',
  'REMOTE_NOT_HOLEPUNCHABLE'
])

const hello = getEncoding('@cero/call-hello')

/** @type {(key: string | Uint8Array) => Uint8Array} */
export function toKey(key) {
  return typeof key === 'string' ? decodeKey(key) : key
}

/** @type {(key: string | Uint8Array) => string} */
export function toId(key) {
  return b4a.toString(toKey(key), 'hex')
}

/**
 * @typedef {object} Conn
 * @property {import('@hyperswarm/secret-stream')} stream
 * @property {number} local  The timestamp this side sent.
 * @property {number} remote  The timestamp the other side sent, 0 until it does.
 * @property {boolean} established
 * @property {number} heard  When a packet last came, 0 until it opens.
 * @property {ReturnType<typeof setTimeout> | null} timer
 * @property {ReturnType<typeof setInterval> | null} tick
 *
 * @typedef {object} Peer
 * @property {string} id
 * @property {Uint8Array} key
 * @property {boolean} lower  Whether this side holds the lower key, whose timestamps break ties.
 * @property {number} attempts
 * @property {boolean} forced  A dial goes through a relay.
 * @property {number} up  When the open connection opened.
 * @property {number} down  When the last one closed.
 * @property {ReturnType<typeof setTimeout> | null} timer
 * @property {Conn | null} dialing
 * @property {Conn | null} current
 * @property {Set<Conn>} conns
 */

/**
 * One live connection to each key in a set, on a DHT the caller owns, under the caller's key pair.
 * Both sides dial; of two connections opening at once, the newer by the lower key's clock stays,
 * and one that still carries packets is never replaced. Events: `'connection'(stream)`,
 * `'disconnection'(stream)`, `'gone'(key)` once no connection to the key is open or opening.
 */
export class Peers extends ReadyResource {
  /**
   * @param {import('hyperdht')} dht
   * @param {{ publicKey: Uint8Array, secretKey: Uint8Array }} keyPair
   * @param {{ relayThrough?: Array<string | Uint8Array> | null }} [opts]  Blind relay keys, for a pair that cannot connect directly.
   */
  constructor(dht, keyPair, { relayThrough } = {}) {
    super()
    if (!dht) throw CeroError.REQUIRED('dht')
    if (!keyPair) throw CeroError.REQUIRED('keyPair')
    /** @type {import('hyperdht')} */
    this.dht = dht
    this.keyPair = keyPair
    /** @type {Uint8Array[] | null} */
    this.relayThrough = relayThrough?.length ? relayThrough.map(toKey) : null
    /** @type {Set<string>} The keys held, in hex. */
    this.keys = new Set()
    this.suspended = false
    /** @private */
    this._started = false
    /** @private @type {Map<string, Peer>} */
    this._peers = new Map()
    /** @private */
    this._clock = 0
    /** @private */
    this._onupdate = () => this._update()
    /** @private */
    this._server = dht.createServer(
      {
        firewall: (key) => !this._wanted(b4a.toString(key, 'hex')),
        relayThrough: () => this._relay(false)
      },
      (stream) => this._accept(stream)
    )
  }

  /** @returns {Map<string, import('@hyperswarm/secret-stream')>} The open connection to each key, by key in hex. */
  get connections() {
    const map = new Map()
    for (const peer of this._peers.values()) {
      if (peer.current) map.set(peer.id, peer.current.stream)
    }
    return map
  }

  /**
   * Whether a connection to `key` is open or opening.
   *
   * @param {string | Uint8Array} key
   * @returns {boolean}
   */
  connecting(key) {
    return this._peers.get(toId(key))?.conns.size > 0
  }

  // dialed at once, beside its own announce: a device that listens already is one dial away, and an
  // announce takes seconds no dial should wait for. One that cannot listen fails as it did, and what
  // it dialed meanwhile goes with it: nothing closes an instance that never opened
  /** @private */
  async _open() {
    this._started = true
    this.dht.on('network-update', this._onupdate)
    try {
      for (const peer of this._peers.values()) this._dial(peer)
      await this._server.listen(this.keyPair)
    } catch (err) {
      this._started = false
      this.dht.off('network-update', this._onupdate)
      for (const peer of this._peers.values()) {
        clearTimeout(peer.timer)
        peer.timer = null
      }
      await this._drop()
      throw err
    }
  }

  /** @private */
  async _close() {
    this.dht.off('network-update', this._onupdate)
    this.keys.clear()
    for (const peer of this._peers.values()) clearTimeout(peer.timer)
    await this._drop()
    await this._server.close()
  }

  /**
   * Hold a connection to `key` until it is removed, dialed as soon as the instance opens. Its own key
   * is skipped.
   *
   * @param {string | Uint8Array} key
   * @returns {void}
   */
  add(key) {
    if (this.closing) throw CeroError.CLOSED('Peers')
    const id = toId(key)
    if (this.keys.has(id) || id === b4a.toString(this.keyPair.publicKey, 'hex')) return
    this.keys.add(id)
    let peer = this._peers.get(id)
    if (!peer) {
      const remote = toKey(key)
      peer = {
        id,
        key: remote,
        lower: b4a.compare(this.keyPair.publicKey, remote) < 0,
        attempts: 0,
        forced: false,
        up: 0,
        down: Date.now(),
        timer: null,
        dialing: null,
        current: null,
        conns: new Set()
      }
      this._peers.set(id, peer)
    }
    this._dial(peer)
  }

  /**
   * Drop `key`: its connection closes and it is not dialed again.
   *
   * @param {string | Uint8Array} key
   * @returns {void}
   */
  remove(key) {
    const id = toId(key)
    if (!this.keys.delete(id)) return
    const peer = this._peers.get(id)
    clearTimeout(peer.timer)
    peer.timer = null
    if (peer.conns.size === 0) this._peers.delete(id)
    for (const conn of peer.conns) conn.stream.destroy()
  }

  /**
   * Hold exactly these keys.
   *
   * @param {Array<string | Uint8Array>} keys
   * @returns {void}
   */
  set(keys) {
    const ids = new Set(keys.map(toId))
    for (const id of this.keys) {
      if (!ids.has(id)) this.remove(id)
    }
    for (const key of keys) this.add(key)
  }

  /**
   * Close every connection and keep the keys: nothing dials or is let in until `resume()`.
   *
   * @returns {Promise<void>}
   */
  async suspend() {
    this.suspended = true
    for (const peer of this._peers.values()) {
      clearTimeout(peer.timer)
      peer.timer = null
    }
    await Promise.all([this._drop(), this._server.suspend()])
  }

  /**
   * Dial every key again at once.
   *
   * @returns {Promise<void>}
   */
  async resume() {
    this.suspended = false
    await this._server.resume()
    for (const peer of this._peers.values()) {
      peer.attempts = 0
      peer.down = Date.now()
      this._dial(peer)
    }
  }

  /** @private */
  _wanted(id) {
    return this._started && !this.suspended && this.keys.has(id)
  }

  /** @private */
  _relay(force) {
    return force || this.dht.randomized ? this.relayThrough : null
  }

  /** @private */
  _now() {
    const now = Date.now()
    this._clock = now > this._clock ? now : this._clock + 1
    return this._clock
  }

  /** @private */
  _dial(peer) {
    if (!this._wanted(peer.id) || peer.current || peer.dialing) return
    const late = Date.now() - peer.down >= RELAY_AFTER
    const relayThrough = this._relay(peer.forced || peer.attempts >= RELAY_ATTEMPTS || late)
    const stream = this.dht.connect(peer.key, { keyPair: this.keyPair, relayThrough })
    peer.dialing = this._attach(peer, stream)
  }

  /** @private */
  _accept(stream) {
    const id = b4a.toString(stream.remotePublicKey, 'hex')
    const peer = this._peers.get(id)
    // a remove or a suspend can land between the firewall and the connection; and a connection that
    // still carries packets stays, or two live instances of one key pair would take turns for good
    if (!this._wanted(id) || (peer.current && alive(peer.current))) {
      stream.on('error', safetyCatch)
      stream.destroy()
      return
    }
    this._attach(peer, stream)
  }

  /** @private */
  _attach(peer, stream) {
    /** @type {Conn} */
    const conn = {
      stream,
      local: this._now(),
      remote: 0,
      established: false,
      heard: 0,
      timer: null,
      tick: null
    }
    peer.conns.add(conn)
    stream.on('error', (err) => {
      if (!UNPUNCHABLE.has(err.code)) return
      peer.forced = true
      peer.attempts = 0
    })
    stream.on('close', () => this._closed(peer, conn))
    const channel = Protomux.from(stream).createChannel({
      protocol: 'cero/peers',
      handshake: hello,
      onopen: (m) => this._established(peer, conn, m)
    })
    channel.open({ version: VERSION, timestamp: conn.local })
    this._watch(conn).catch(safetyCatch)
    return conn
  }

  // both sides send a keepalive every second: no packet for IDLE ms is a dead path
  /** @private */
  async _watch(conn) {
    const { stream } = conn
    if (!(await stream.opened) || stream.destroying) return
    stream.setKeepAlive(KEEP_ALIVE)
    if (!conn.established) conn.timer = setTimeout(() => stream.destroy(), ESTABLISH)
    let seen = stream.rawStream.packetsReceived
    conn.heard = Date.now()
    conn.tick = setInterval(() => {
      const packets = stream.rawStream.packetsReceived
      if (packets !== seen) {
        seen = packets
        conn.heard = Date.now()
      } else if (!alive(conn)) {
        stream.destroy()
      }
    }, TICK)
  }

  /** @private */
  _established(peer, conn, { timestamp }) {
    if (timestamp === 0) {
      conn.stream.destroy()
      return
    }
    clearTimeout(conn.timer)
    conn.remote = timestamp
    conn.established = true
    if (peer.dialing === conn) peer.dialing = null
    this._pick(peer)
  }

  // both sides read the lower key's timestamps, so both keep the same connection
  /** @private */
  _pick(peer) {
    let best = null
    for (const conn of peer.conns) {
      if (!conn.established || conn.stream.destroying) continue
      if (best === null || order(peer, conn) > order(peer, best)) best = conn
    }
    if (best === null) return
    for (const conn of peer.conns) {
      if (conn !== best && conn.established) conn.stream.destroy()
    }
    const prev = peer.current
    if (prev === best) return
    peer.current = best
    peer.up = Date.now()
    this.emit('connection', best.stream)
    if (prev) this.emit('disconnection', prev.stream)
  }

  /** @private */
  _closed(peer, conn) {
    clearTimeout(conn.timer)
    clearInterval(conn.tick)
    peer.conns.delete(conn)
    if (peer.dialing === conn) peer.dialing = null
    if (peer.current === conn) {
      peer.current = null
      peer.down = Date.now()
      // the time it carried packets: a silence counts only once it is cut
      if (conn.heard - peer.up >= STABLE) {
        peer.attempts = 0
        peer.forced = false
      }
      this.emit('disconnection', conn.stream)
    }
    if (peer.conns.size === 0) {
      if (!this.keys.has(peer.id)) this._peers.delete(peer.id)
      this.emit('gone', peer.id)
    }
    if (peer.current) return
    this._pick(peer)
    if (!peer.current) this._retry(peer)
  }

  /** @private */
  _retry(peer) {
    if (!this._wanted(peer.id) || peer.dialing || peer.timer) return
    const backoff = BACKOFFS[Math.min(peer.attempts++, BACKOFFS.length - 1)]
    peer.timer = setTimeout(
      () => {
        peer.timer = null
        this._dial(peer)
      },
      backoff + Math.round(Math.random() * JITTER)
    )
  }

  // a new address: tell the DHT, probe the open connections, dial the waiting ones now
  /** @private */
  _update() {
    this._server.refresh()
    for (const peer of this._peers.values()) {
      peer.current?.stream.sendKeepAlive()
      if (peer.timer === null) continue
      clearTimeout(peer.timer)
      peer.timer = null
      this._dial(peer)
    }
  }

  /** @private */
  _drop() {
    const closing = []
    for (const peer of this._peers.values()) {
      for (const { stream } of peer.conns) {
        closing.push(new Promise((resolve) => stream.once('close', resolve)))
        stream.destroy()
      }
    }
    return Promise.all(closing)
  }
}

function order(peer, conn) {
  return peer.lower ? conn.local : conn.remote
}

function alive(conn) {
  return !conn.stream.destroying && Date.now() - conn.heard < IDLE
}
