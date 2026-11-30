import { parse, write } from 'sdp-transform'
import { inTurn } from '@cero-base/core/utils'

const HOST = '127.0.0.1'
// max-bundle: an offer sends from one local port from the start, so the worker follows one sender
const CONFIG = { iceServers: [], rtcpMuxPolicy: 'require', bundlePolicy: 'max-bundle' }
// by mid, in the order the offerer adds them
const LANES = ['audio', 'video', 'screen']
const KINDS = ['audio', 'video', 'video']

/**
 * How long a connection may stay unconnected before the side that offers starts it over: from its
 * offer, and from a drop. A lost offer or answer heals at the first.
 */
export const durations = { deadline: 5000, grace: 2000 }

/**
 * @typedef {object} Bindings  The WebRTC a line's media runs on: `react-native-webrtc`, or a window's own.
 * @property {typeof RTCPeerConnection} RTCPeerConnection
 * @property {typeof MediaStream} MediaStream
 *
 * @typedef {object} Bridge  The worker's side of a line: this device's lanes once its row is read, and the local port of each other device with the description it sent last.
 * @property {{ id: string, audio: boolean, video: boolean, screen: boolean } | null} self
 * @property {Array<{ id: string, port: number, seq?: number, type?: Signal['type'], sdp?: string }>} peers
 *
 * @typedef {{ type: 'offer' | 'answer', sdp: string }} Signal  A WebRTC description.
 *
 * @typedef {object} Conn
 * @property {string} id
 * @property {number} port
 * @property {RTCPeerConnection} pc
 * @property {boolean} offerer
 * @property {RTCRtpTransceiver[] | null} lanes
 * @property {boolean} heard  A description from the other side reached it.
 * @property {{ stream: MediaStream, screen: MediaStream } | null} streams
 * @property {boolean} closed
 * @property {Promise<void> | null} turn
 * @property {ReturnType<typeof setTimeout> | null} timer  When the side that offers starts it over, unless connected by then.
 */

/**
 * The bindings to run on: the ones given, else the window's.
 *
 * @param {Bindings | null} [webrtc]
 * @returns {Bindings | null}
 */
export function bindings(webrtc) {
  if (webrtc) return webrtc
  return typeof globalThis.RTCPeerConnection === 'function' ? globalThis : null
}

/**
 * A line's WebRTC: one connection per device on the call, its media through the worker's local port
 * for that device, so no ICE server is needed.
 */
export class Media {
  /**
   * @param {Bindings} webrtc
   * @param {{ send: (id: string, port: number, data: Signal) => void, onchange: () => void, onerror: (err: Error) => void }} opts  `send` a signal to the device on `port`.
   */
  constructor(webrtc, { send, onchange, onerror }) {
    this.webrtc = webrtc
    /** @type {MediaStream | null} The camera and microphone. */
    this.camera = null
    /** @type {MediaStream | null} */
    this.screen = null
    this.muted = { audio: false, video: false }
    this.closed = false
    /** @private */
    this._send = send
    /** @private */
    this._onchange = onchange
    /** @private */
    this._onerror = onerror
    /** @private */
    this._self = ''
    // the last description taken from each device
    /** @private @type {Map<string, number>} */
    this._taken = new Map()
    // this device's lanes as its row shows them
    /** @private @type {Bridge['self']} */
    this._row = null
    /** @private @type {Map<string, Conn>} */
    this._conns = new Map()
  }

  /**
   * Take the worker's side as it is now: a new port rebuilds that device's connection, and the
   * description a device sent last is applied once.
   *
   * @param {Bridge} bridge
   * @returns {void}
   */
  update({ self, peers }) {
    if (this.closed || !self) return
    this._self = self.id
    // a lane goes out only while this device's row shows it on, whoever turned it off
    const moved = LANES.some((lane) => this._row?.[lane] !== self[lane])
    this._row = self
    if (moved) for (const conn of this._conns.values()) this._attach(conn, [0, 1, 2])
    const ports = new Map(peers.map(({ id, port }) => [id, port]))
    for (const [id, conn] of this._conns) if (ports.get(id) !== conn.port) this._drop(conn)
    for (const [id, port] of ports) if (!this._conns.has(id)) this._open(id, port)
    for (const { id, seq, type, sdp } of peers) {
      // taken once, however often the worker's side is read
      if (!(seq > (this._taken.get(id) ?? 0))) continue
      this._taken.set(id, seq)
      this._route(this._conns.get(id), { type, sdp })
    }
  }

  /**
   * What a device shows: its media only while connected, its screen only while its row shares one.
   *
   * @param {string} id
   * @param {boolean} sharing
   * @returns {{ stream: MediaStream | null, screen: MediaStream | null, connected: boolean }}
   */
  entry(id, sharing) {
    const conn = this._conns.get(id)
    const connected = !!conn?.streams && conn.pc.connectionState === 'connected'
    return {
      stream: connected ? conn.streams.stream : null,
      screen: connected && sharing ? conn.streams.screen : null,
      connected
    }
  }

  /** @param {MediaStream | null} stream  The camera and microphone, or none. */
  share(stream) {
    this.camera = stream
    // a mute holds on the new tracks; one the app turned off is never turned on here, only by an unmute
    for (const lane of ['audio', 'video']) {
      if (this.muted[lane]) for (const track of tracks(stream, lane)) track.enabled = false
    }
    for (const conn of this._conns.values()) this._attach(conn, [0, 1])
  }

  /** @param {MediaStream | null} stream  A screen, or none. */
  present(stream) {
    this.screen = stream
    for (const conn of this._conns.values()) this._attach(conn, [2])
  }

  /**
   * @param {'audio' | 'video'} lane
   * @param {boolean} on
   */
  lane(lane, on) {
    this.muted[lane] = !on
    for (const track of tracks(this.camera, lane)) track.enabled = on
    for (const conn of this._conns.values()) this._attach(conn, [LANES.indexOf(lane)])
  }

  close() {
    this.closed = true
    for (const conn of this._conns.values()) this._drop(conn)
  }

  /** @private */
  _open(id, port) {
    const was = this._conns.get(id)
    if (was) this._drop(was)
    const pc = new this.webrtc.RTCPeerConnection(CONFIG)
    /** @type {Conn} */
    const conn = {
      id,
      port,
      pc,
      offerer: this._self > id,
      lanes: null,
      heard: false,
      streams: null,
      closed: false,
      turn: null,
      timer: null
    }
    pc.addEventListener('connectionstatechange', () => this._state(conn))
    this._conns.set(id, conn)
    if (conn.offerer) {
      conn.lanes = KINDS.map((kind) => pc.addTransceiver(kind, { direction: 'sendrecv' }))
      this._attach(conn, [0, 1, 2])
      this._turn(conn, () => this._describe(conn, () => pc.createOffer()))
      this._due(conn, durations.deadline)
    }
    this._onchange()
    return conn
  }

  // decided as it arrives, so the signals after it reach the connection it chose
  /** @private */
  _route(conn, data) {
    const { type } = data
    if (type === 'offer') {
      // the other side started over
      if (conn.heard) conn = this._open(conn.id, conn.port)
      conn.heard = true
    } else if (type === 'answer') {
      if (conn.heard) return
      conn.heard = true
    }
    this._turn(conn, () => this._take(conn, data))
  }

  /** @private */
  async _take(conn, { type, sdp }) {
    await conn.pc.setRemoteDescription({ type, sdp: route(sdp, conn.port) })
    if (type !== 'offer') return
    conn.lanes = laned(conn.pc.getTransceivers())
    if (!conn.lanes) throw new Error('an offer carries a microphone, a camera and a screen lane')
    for (const transceiver of conn.lanes) transceiver.direction = 'sendrecv'
    this._attach(conn, [0, 1, 2])
    await this._describe(conn, () => conn.pc.createAnswer())
  }

  /** @private */
  async _describe(conn, make) {
    await conn.pc.setLocalDescription(await make())
    const { type, sdp } = conn.pc.localDescription
    this._send(conn.id, conn.port, { type, sdp })
  }

  /** @private */
  _attach(conn, lanes) {
    if (!conn.lanes) return
    for (const i of lanes) {
      const track = this._track(LANES[i])
      conn.lanes[i].sender.replaceTrack(track).catch((err) => conn.closed || this._onerror(err))
    }
  }

  /** @private */
  _track(lane) {
    if (!this._row?.[lane]) return null
    if (lane === 'screen') return tracks(this.screen, 'video')[0] ?? null
    return this.muted[lane] ? null : (tracks(this.camera, lane)[0] ?? null)
  }

  // not connected by then, the side that offers starts over, and the other rebuilds on its offer
  /** @private */
  _due(conn, ms) {
    clearTimeout(conn.timer)
    conn.timer = setTimeout(() => {
      if (!conn.closed && conn.pc.connectionState !== 'connected') this._open(conn.id, conn.port)
    }, ms)
  }

  /** @private */
  _state(conn) {
    const state = conn.pc.connectionState
    // lost on a port that did not move: the side that offers starts over, the other rebuilds on its offer
    if (state === 'failed' && conn.offerer && !conn.closed) {
      this._open(conn.id, conn.port)
      return
    }
    if (state === 'connected') clearTimeout(conn.timer)
    if (state === 'disconnected' && conn.offerer && !conn.closed) {
      this._due(conn, durations.grace)
    }
    if (conn.pc.connectionState === 'connected' && !conn.streams) {
      const [audio, video, screen] = conn.lanes.map((transceiver) => transceiver.receiver.track)
      const { MediaStream } = this.webrtc
      conn.streams = { stream: new MediaStream([audio, video]), screen: new MediaStream([screen]) }
    }
    this._onchange()
  }

  /** @private */
  _turn(conn, fn) {
    conn.turn = inTurn(conn.turn, fn).catch((err) => conn.closed || this._onerror(err))
  }

  // closed before another takes its port: its probes must not reach the next one
  /** @private */
  _drop(conn) {
    conn.closed = true
    clearTimeout(conn.timer)
    if (this._conns.get(conn.id) === conn) this._conns.delete(conn.id)
    conn.pc.close()
    this._onchange()
  }
}

// an offer's lanes by mid, or null when they are not the three in their order
function laned(transceivers) {
  const lanes = KINDS.map((kind, i) =>
    transceivers.find((t) => t.mid === String(i) && t.receiver.track?.kind === kind)
  )
  return transceivers.length === KINDS.length && lanes.every(Boolean) ? lanes : null
}

function tracks(stream, lane) {
  if (!stream) return []
  return lane === 'audio' ? stream.getAudioTracks() : stream.getVideoTracks()
}

// the other device is reached through this host's port for it, its own addresses are never tried
function route(sdp, port) {
  const parsed = parse(sdp)
  for (const media of parsed.media) {
    media.port = port
    media.connection = { version: 4, ip: HOST }
    if (media.rtcp) media.rtcp = { port, netType: 'IN', ipVer: 4, address: HOST }
    media.candidates = [
      { foundation: '1', component: 1, transport: 'udp', priority: 1, ip: HOST, port, type: 'host' }
    ]
  }
  return write(parsed)
}
