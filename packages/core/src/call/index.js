import EventEmitter from 'events'
import ReadyResource from 'ready-resource'
import Protomux from 'protomux'
import c from 'compact-encoding'
import b4a from 'b4a'
import safetyCatch from 'safety-catch'

import { CeroError } from '../lib/errors.js'
import { getEncoding } from '../lib/spec/index.js'
import { Peers, toId } from './peers.js'

export { Peers }

const HOST = '127.0.0.1'
const PROTOCOL = 'cero/call'
const MARKER = 0xca
const ALIASES = 256
// an offer or an answer for three lanes is a few KB
const SIGNAL = 65536
const TYPES = ['offer', 'answer']
// a negotiation is a handful of signals: more waiting than this, the channel is not coming
const SIGNALS = 32
// the first handshake packets and a few hundred ms of audio: older media is too late to play
const DATAGRAMS = 64
const Open = getEncoding('@cero/call-open')
const Signal = getEncoding('@cero/call-signal')
/** @type {WeakMap<object, Link>} */
const links = new WeakMap()

// the datagrams of one connection, routed to its bridges by the alias they carry
class Link {
  constructor(stream) {
    this.stream = stream
    /** @type {Map<number, Bridge>} By the other side's alias. */
    this.bridges = new Map()
    /** @type {Set<number>} This side's aliases in use. */
    this.aliases = new Set()
    /** @type {Set<string>} The ids of the bridges, in hex. */
    this.ids = new Set()
    this.last = ALIASES - 1
    this._onmessage = (msg) => {
      if (msg[1] === MARKER) this.bridges.get(msg[0])?._inbound(msg.subarray(2))
    }
    // as they are: what an app's WebRTC sends is encrypted end to end already
    stream.rawStream.on('message', this._onmessage)
  }

  static from(stream) {
    return links.get(stream) ?? links.set(stream, new Link(stream)).get(stream)
  }

  // the one least recently handed out, so a late datagram for a closed bridge misses the next one
  alias() {
    for (let i = 1; i <= ALIASES; i++) {
      const alias = (this.last + i) % ALIASES
      if (this.aliases.has(alias)) continue
      this.aliases.add(alias)
      return (this.last = alias)
    }
    throw CeroError.CONFLICT(`a connection carries at most ${ALIASES} bridges`)
  }

  release(bridge) {
    this.aliases.delete(bridge.alias)
    this.ids.delete(bridge._key)
    this.bridges.delete(bridge.remote)
    if (this.aliases.size === 0) {
      this.stream.rawStream.off('message', this._onmessage)
      links.delete(this.stream)
    }
  }
}

function keep(queue, item, cap) {
  if (queue.length === cap) queue.shift()
  queue.push(item)
}

/**
 * A signal as it crosses: `INVALID` for what is no offer or answer, or is over 64 KiB.
 *
 * @param {{ type: 'offer' | 'answer', sdp: string }} signal
 * @returns {{ type: number, sdp: string }}
 */
function encode(signal) {
  const type = TYPES.indexOf(signal?.type)
  if (type < 0 || typeof signal.sdp !== 'string') {
    throw CeroError.INVALID('a signal is an offer or an answer')
  }
  if (b4a.byteLength(signal.sdp) > SIGNAL) {
    throw CeroError.INVALID(`a signal is at most ${SIGNAL} bytes`)
  }
  return { type, sdp: signal.sdp }
}

/**
 * A local UDP port for one call over one open connection: what is sent to `port` from this host
 * reaches the bridge of the same `id` on the other end, which hands it to the local port that last
 * sent to it. Media goes as it is, may be dropped and never waits behind other media. Signals are
 * WebRTC descriptions, in order.
 */
export class Bridge extends EventEmitter {
  /**
   * @param {import('@hyperswarm/secret-stream')} stream  An open connection.
   * @param {{ id: Uint8Array, udx: import('udx-native') }} opts  `id` names the call on both ends; `udx` makes the socket, the DHT's.
   */
  constructor(stream, { id, udx }) {
    super()
    if (!id) throw CeroError.REQUIRED('id')
    if (!udx) throw CeroError.REQUIRED('udx')
    const link = Link.from(stream)
    const key = b4a.toString(id, 'hex')
    if (link.ids.has(key)) throw CeroError.CONFLICT('this connection has a bridge for this id')
    /** @type {import('@hyperswarm/secret-stream')} */
    this.stream = stream
    this.id = id
    /** This side's alias, at the head of each datagram it sends. */
    this.alias = link.alias()
    /** The other side's, -1 until the channel opens. */
    this.remote = -1
    this.opened = false
    /** The other end routes this side's datagrams: media flows. */
    this.routed = false
    this.closed = false
    /** The local port media last came from; 0 before any. */
    this.sender = 0
    /** @type {import('udx-native/lib/socket.js')} */
    this.socket = udx.createSocket()
    this.socket.bind(0, HOST)
    /** @type {number} The port to send media to. */
    this.port = this.socket.address().port
    /** @private */
    this._key = key
    /** @private */
    this._link = link
    /** @private */
    this._out = []
    /** @private */
    this._in = []
    /** @private */
    this._signals = []
    /** @private */
    this._closing = null
    /** @private */
    this._channel = null
    /** @private */
    this._mux = Protomux.from(stream)
    /** @private */
    this._onclose = () => this.close()
    link.ids.add(key)
    this.socket.on('message', (buf, { host, port }) => {
      if (host !== HOST) return
      // an app's connection made over sends from a new port: media goes back to the live one
      if (port !== this.sender) {
        this.sender = port
        for (const queued of this._in) this.socket.trySend(queued, port, HOST)
        this._in = []
      }
      if (this.routed) this._forward(buf)
      else keep(this._out, buf, DATAGRAMS)
    })
    stream.once('close', this._onclose)
    // the other end turns this open down while it has no bridge for the id, and opens itself once it has
    this._mux.pair({ protocol: PROTOCOL, id }, () => this._connect())
    this._connect()
  }

  /**
   * Send a description to the other end, in order; kept until the channel opens.
   *
   * @param {{ type: 'offer' | 'answer', sdp: string }} signal
   * @returns {void}
   */
  signal(signal) {
    const message = encode(signal)
    if (this.opened) this._channel.messages[0].send(message)
    else keep(this._signals, message, SIGNALS)
  }

  /**
   * Tell the other end how loud this device speaks, while the channel is open; dropped before.
   *
   * @param {number} level
   * @returns {void}
   */
  level(level) {
    if (this.opened) this._channel.messages[2].send(level)
  }

  /** @returns {Promise<void>} Resolves once the socket is closed. */
  close() {
    if (this._closing) return this._closing
    this._closing = this.socket.close().catch(safetyCatch)
    this.closed = true
    this.stream.off('close', this._onclose)
    this._mux.unpair({ protocol: PROTOCOL, id: this.id })
    this._link.release(this)
    this._channel?.close()
    this._out = []
    this._in = []
    this._signals = []
    this.emit('close')
    return this._closing
  }

  /** @private */
  _connect() {
    const channel = this._mux.createChannel({
      protocol: PROTOCOL,
      id: this.id,
      handshake: Open,
      onopen: ({ alias }) => {
        this.remote = alias
        this._link.bridges.set(alias, this)
        this.opened = true
        for (const data of this._signals) this._channel.messages[0].send(data)
        this._signals = []
        // a datagram is not ordered with the stream, so one sent at the open could beat it there
        this._channel.messages[1].send(null)
        this.emit('open')
      },
      onclose: () => this.opened && this.close(),
      messages: [
        {
          encoding: Signal,
          // a type this side does not know, or a description past the cap, closes the bridge
          onmessage: ({ type, sdp }) =>
            !TYPES[type] || b4a.byteLength(sdp) > SIGNAL
              ? this.close()
              : this.emit('signal', { type: TYPES[type], sdp })
        },
        {
          encoding: c.none,
          onmessage: () => {
            this.routed = true
            for (const buf of this._out) this._forward(buf)
            this._out = []
          }
        },
        // a release before it ignores it, as a channel ignores a message it does not declare
        { encoding: c.uint, onmessage: (level) => this.emit('level', level) }
      ]
    })
    // the other end opened a second channel for the id while this one is open
    if (!channel) return
    this._channel = channel
    channel.open({ alias: this.alias })
  }

  /** @private */
  _inbound(buf) {
    if (this.sender) this.socket.trySend(buf, this.sender, HOST)
    else keep(this._in, buf, DATAGRAMS)
  }

  /** @private */
  _forward(buf) {
    const out = b4a.allocUnsafe(buf.byteLength + 2)
    out[0] = this.alias
    out[1] = MARKER
    out.set(buf, 2)
    this.stream.rawStream.trySend(out)
  }
}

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
    this._peers.on('gone', (peerId) => this._announce(peerId))
    this.on('newListener', (event, fn) => {
      if (event === 'peer') for (const [id, port] of this.peers) queueMicrotask(() => fn(id, port))
    })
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
    const { open, any } = this._scan(toId(key))
    const bridge = open || any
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

  /**
   * The newest open bridge to a device, and the newest of any state.
   *
   * @param {string} id  The device's key in hex.
   * @returns {{ open: Bridge | null, any: Bridge | null }}
   * @private
   */
  _scan(id) {
    let open = null
    let any = null
    for (const [bridge, key] of this._bridges) {
      if (key !== id) continue
      any = bridge
      if (bridge.opened) open = bridge
    }
    return { open, any }
  }

  // a connection still opening keeps the device on its last port: it opens, or closes within its own
  // timeouts and the 3 s the hello has
  /** @private */
  _announce(id) {
    const { open, any } = this._scan(id)
    const prev = this.peers.get(id)
    const port = open ? open.port : any || this._peers.connecting(id) ? prev : undefined
    if (port === prev) return
    if (port === undefined) {
      this.peers.delete(id)
      this.emit('peer-close', id)
    } else {
      this.peers.set(id, port)
      this.emit('peer', id, port)
    }
  }
}
