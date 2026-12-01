import { parse } from 'sdp-transform'

const LAN = '192.168.1.20'
let next = 40000

// a WebRTC with no media, one per device: each connection records what it is given, gathers
// candidates on the LAN and on 127.0.0.1, and connects once it has both descriptions. Its
// statistics give the microphone at the `level` a test sets, `read` counts them and `by` says what
// read last: totals of energy and duration, `audioLevel` alone with `stats: 'level'`, none with
// `'none'`, a rejection with `'fail'`; with `senders: true` the audio sender reads them too
export function webrtc({ stats = 'energy', senders = false } = {}) {
  const pcs = []
  const rtc = { level: 0, read: 0, by: null }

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

  function transceiver(kind, direction, mid, pc) {
    const sender = {
      track: null,
      tracks: [],
      async replaceTrack(track) {
        sender.track = track
        sender.tracks.push(track)
      }
    }
    if (senders && kind === 'audio' && stats !== 'none') {
      sender.getStats = async () => pc.report('sender')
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
      this.energy = 0
      this.duration = 0
      pcs.push(this)
    }

    async getStats() {
      return this.report('pc')
    }

    // a quarter second more of the microphone at the level the test set, each time it is read
    report(by) {
      rtc.read++
      rtc.by = by
      if (stats === 'fail') throw new Error('no statistics')
      this.duration += 0.25
      this.energy += rtc.level ** 2 * 0.25
      const source =
        stats === 'level'
          ? { type: 'media-source', kind: 'audio', audioLevel: rtc.level }
          : {
              type: 'media-source',
              kind: 'audio',
              totalAudioEnergy: this.energy,
              totalSamplesDuration: this.duration
            }
      return new Map([
        [
          'in',
          { type: 'inbound-rtp', kind: 'audio', totalAudioEnergy: 9, totalSamplesDuration: 1 }
        ],
        ['video', { type: 'media-source', kind: 'video' }],
        ['mic', source]
      ])
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push(fn)
    }

    emit(type, event = {}) {
      for (const fn of this.listeners.get(type) ?? []) fn(event)
    }

    addTransceiver(kind, { direction }) {
      const added = transceiver(kind, direction, null, this)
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
          this.transceivers.push(transceiver(media.type, 'recvonly', String(media.mid), this))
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

  if (stats === 'none') delete RTCPeerConnection.prototype.getStats
  const camera = () =>
    new MediaStream([new MediaStreamTrack('audio'), new MediaStreamTrack('video')])
  const screen = () => new MediaStream([new MediaStreamTrack('video')])
  return Object.assign(rtc, { RTCPeerConnection, MediaStream, pcs, camera, screen })
}
