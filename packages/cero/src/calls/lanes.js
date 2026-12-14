import AbortController from 'bare-abort-controller'
import { CeroError } from '@cero-base/core/errors'
import { Media, bindings } from './media.js'
import { Live } from '../lib/changes.js'
import { CALL_LANES, CALL_FLAGS } from '../lib/constants.js'

class Lanes extends Live {
  constructor(id) {
    super()
    this.id = id
    this.closed = false
    this._abort = new AbortController()
    this._owned = new Set()
    const fields = ['id', 'memberId', ...CALL_FLAGS, 'sharing', 'stream', 'status', 'level']
    this.refs = {}
    for (const name of ['peers', 'call', ...CALL_FLAGS]) {
      const kind = name === 'peers' ? 'collection' : 'single'
      this.refs[name] = name === 'peers' ? { kind, fields } : { kind }
      this[name] = { ctx: this, name, store: this, kind }
    }
  }

  get signal() {
    return this._abort.signal
  }

  own(stream) {
    if (this.closed) stream.push(null)
    else this._owned.add(stream)
    stream.once('close', () => this._owned.delete(stream))
    return stream
  }

  _wire(webrtc, stream, events) {
    const api = bindings(webrtc)
    if (!api) return
    this._media = new Media(api, { ...events, onchange: () => this._changed() })
    this._media.share(stream)
  }

  async lane(lane, on) {
    if (this.closed) throw CeroError.CLOSED('Line')
    this._media?.lane(lane, on)
    await this._flag(lane, on)
  }

  async share(kind, stream) {
    if (this.closed) throw CeroError.CLOSED('Line')
    if (kind !== 'screen') return this._media?.share(stream)
    if (!this._media && stream) return
    this._media?.present(stream)
    await this._flag('screen', !!stream)
  }

  _ended() {
    this.closed = true
    this._told.clear()
    for (const stream of [...this._owned]) stream.push(null)
    this._abort.abort()
  }
}

function media(stream) {
  if (typeof stream?.getTracks !== 'function') throw CeroError.INVALID('a stream is a MediaStream')
  return stream
}

function muted(stream) {
  if (!stream) return []
  const tracks = { audio: stream.getAudioTracks(), video: stream.getVideoTracks() }
  return CALL_LANES.filter((lane) => !tracks[lane].some((track) => track.enabled))
}

export { Lanes, media, muted }
