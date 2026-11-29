import { parse } from 'sdp-transform'

const LAN = '192.168.1.20'
let next = 40000

// a WebRTC with no media, one per device: each connection records what it is given, gathers
// candidates on the LAN and on 127.0.0.1, and connects once it has both descriptions
export function webrtc() {
  const pcs = []

  class MediaStreamTrack {
    constructor(kind) {
      this.kind = kind
      this.id = `${kind}-${++next}`
      this.enabled = true
    }
  }

  class MediaStream {
    constructor(tracks = []) {
      this.id = `stream-${++next}`
      this.tracks = [...tracks]
    }

    getTracks() {
      return [...this.tracks]
    }

    getAudioTracks() {
      return this.tracks.filter((track) => track.kind === 'audio')
    }

    getVideoTracks() {
      return this.tracks.filter((track) => track.kind === 'video')
    }
  }

  function transceiver(kind, direction, mid = null) {
    const sender = {
      track: null,
      tracks: [],
      async replaceTrack(track) {
        sender.track = track
        sender.tracks.push(track)
      }
    }
    return { kind, mid, direction, sender, receiver: { track: new MediaStreamTrack(kind) } }
  }

  class RTCPeerConnection {
    constructor(config) {
      this.config = config
      this.connectionState = 'new'
      this.localDescription = null
      this.remoteDescription = null
      this.remotes = []
      this.closed = false
      this.port = ++next
      this.transceivers = []
      this.listeners = new Map()
      pcs.push(this)
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push(fn)
    }

    emit(type, event = {}) {
      for (const fn of this.listeners.get(type) ?? []) fn(event)
    }

    addTransceiver(kind, { direction }) {
      const added = transceiver(kind, direction)
      this.transceivers.push(added)
      return added
    }

    getTransceivers() {
      return [...this.transceivers]
    }

    async createOffer() {
      return { type: 'offer', sdp: this.sdp() }
    }

    async createAnswer() {
      return { type: 'answer', sdp: this.sdp() }
    }

    async setLocalDescription(description) {
      this.open()
      const first = !this.localDescription
      this.localDescription = description
      this.transceivers.forEach((added, i) => (added.mid ??= String(i)))
      if (first) queueMicrotask(() => this.gather())
      this.check()
    }

    async setRemoteDescription(description) {
      this.open()
      this.remoteDescription = description
      this.remotes.push(description)
      if (description.type === 'offer' && !this.transceivers.length) {
        for (const media of parse(description.sdp).media) {
          this.transceivers.push(transceiver(media.type, 'recvonly', String(media.mid)))
        }
      }
      this.check()
    }

    // what a test sets: the state, as a real one moves on its own
    state(state) {
      if (this.closed) return
      this.connectionState = state
      this.emit('connectionstatechange')
    }

    close() {
      this.closed = true
      this.connectionState = 'closed'
    }

    open() {
      if (this.closed) throw Object.assign(new Error('closed'), { name: 'InvalidStateError' })
    }

    check() {
      const described = this.localDescription && this.remoteDescription
      if (described && this.connectionState === 'new') queueMicrotask(() => this.state('connected'))
    }

    gather() {
      for (const candidate of [
        `candidate:1 1 udp 2122260223 ${LAN} 50000 typ host`,
        'candidate:2 1 tcp 1518280447 127.0.0.1 9 typ host tcptype active',
        `candidate:3 1 udp 2122260223 127.0.0.1 ${this.port} typ host`
      ]) {
        this.emit('icecandidate', { candidate: { candidate } })
      }
      this.emit('icecandidate', { candidate: null })
    }

    sdp() {
      const lines = ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0 1 2']
      this.transceivers.forEach(({ kind }, i) => {
        lines.push(
          `m=${kind} 9 UDP/TLS/RTP/SAVPF 96`,
          'c=IN IP4 0.0.0.0',
          'a=rtcp:9 IN IP4 0.0.0.0',
          `a=candidate:1 1 udp 2122260223 ${LAN} 50000 typ host`,
          `a=ice-ufrag:u${this.port}`,
          'a=ice-pwd:passwordpasswordpassword',
          `a=mid:${i}`,
          'a=sendrecv',
          'a=rtcp-mux',
          `a=rtpmap:96 ${kind === 'audio' ? 'opus/48000/2' : 'VP8/90000'}`
        )
      })
      return lines.join('\r\n') + '\r\n'
    }
  }

  const camera = () =>
    new MediaStream([new MediaStreamTrack('audio'), new MediaStreamTrack('video')])
  const screen = () => new MediaStream([new MediaStreamTrack('video')])
  return { RTCPeerConnection, MediaStream, pcs, camera, screen }
}
