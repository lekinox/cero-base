import hid from 'hypercore-id-encoding'
import b4a from 'b4a'
import { CeroError } from '@cero-base/core/errors'
import { inTurn } from '@cero-base/core/utils'
import { Call } from '@cero-base/core/call'
import { Media, bindings, LOUDEST, DURATIONS as sampling } from './media.js'
import { Lanes } from './lanes.js'
import { page } from '../lib/rows.js'
import { call, get } from '../operators/crud.js'
import { close } from '../operators/close.js'
import { STATUS, CALL_DURATIONS } from '../lib/constants.js'

const ghost = (row, now) => now - row.lastSeenAt >= CALL_DURATIONS.ghost
const hex = (key) => b4a.toString(hid.decode(key), 'hex')
const lanes = ({ id, audio, video, screen }) => ({ id, audio, video, screen })
let dials = 0

class Line extends Lanes {
  constructor(calls, shared, device, stream, keyPair) {
    super(`${shared.id}/${device}/${++dials}`)
    this.refs = { ...this.refs, _lanes: {}, _ports: {} }
    this._calls = calls
    this._shared = shared
    this._device = device
    this._keys = new Map()
    this._met = new Set()
    this._signals = new Map()
    this._seq = 0
    this._levels = new Map()
    this._soon = null
    this._late = false
    this._mine = null
    this._beat = null
    this._beating = false
    this._ghost = null
    this._sleeping = null
    this._closing = null
    this._updating = null
    this._start(stream, keyPair)
  }

  _start(stream, keyPair) {
    const shared = this._shared
    const { me } = this._calls
    const { dht, relayThrough } = me.device.network
    this._key = hid.encode(keyPair.publicKey)
    this._call = new Call({ dht, keyPair, id: shared.id, relayThrough })
    this._call.on('peer', (key) => this._moved(key)).on('peer-close', (key) => this._moved(key))
    this._call.on('signal', (key, data) => this._heard(key, data))
    this._call.on('level', (key, level) => this._voice(key, level))
    this._call.ready().catch((err) => this._report(err))
    this._media = this._wired(bindings(me.device.options.webrtc), stream)
    const turned = () => {
      const step = () => (me.suspended ? this._call.suspend() : this._call.resume())
      this._sleeping = inTurn(this._sleeping, step).catch((err) => this._report(err))
      if (!me.suspended) this._update()
    }
    me.on('suspend', turned).on('resume', turned)
    const unturned = () => me.off('suspend', turned).off('resume', turned)
    this._offs = [shared.database.onUpdate('participants', () => this._update()), unturned]
    this._offs.push(shared.database.onUpdate('calls', () => this._changed()))
    this._schedule()
    this._update()
  }

  _wired(webrtc, stream) {
    if (!webrtc) return null
    const media = new Media(webrtc, {
      send: (id, port, data) => this.send(id, port, data),
      onchange: () => this._changed(),
      onerror: (err) => this._report(err),
      onlevel: (level) => this.say(level)
    })
    media.share(stream)
    return media
  }

  async get(name, query) {
    if (name === '_ports') return { data: this._feed() }
    const { mine, others } = await this._rows()
    if (name === 'call') return mine ? get(this._shared.calls, mine.callId) : { data: null }
    if (name === '_lanes') return { data: mine && lanes(mine) }
    if (name !== 'peers') return { data: mine?.[name] ?? null }
    const now = this._calls.now()
    const data = others.filter((row) => !ghost(row, now)).map((row) => this._entry(row))
    return page(data, query)
  }

  close() {
    return (this._closing ??= this._shut(true))
  }

  async ring(to) {
    await call(this._shared.callJoin, { call: (await this._seat()).callId, to, key: this._key })
  }

  async finish() {
    await call(this._shared.callEnd, { call: (await this._seat()).callId })
  }

  waitHeld() {
    return this._shared.database.waitHeld()
  }

  send(id, port, data) {
    for (const [key, peer] of this._keys) {
      if (peer === id && this._call.peers.get(key) === port) return this._call.signal(key, data)
    }
  }

  say(level) {
    this._call.level(level)
  }

  _flag(lane, on) {
    return call(this._shared.callLane, { lane, on })
  }

  _drop() {
    return (this._closing ??= this._shut(false))
  }

  async _seat() {
    const { mine } = await this._rows()
    if (!mine) throw CeroError.CLOSED('Line')
    return mine
  }

  _voice(key, level) {
    const id = this._keys.get(key)
    if (!id || level > LOUDEST) return
    this._levels.set(id, level)
    if (this._soon) this._late = true
    else this._sound()
  }

  _sound() {
    this._late = false
    this._changed()
    this._soon = setTimeout(() => {
      this._soon = null
      if (this._late) this._sound()
    }, sampling.sample)
  }

  async _shut(leave) {
    this.closed = true
    for (const timer of [this._beat, this._ghost, this._soon]) clearTimeout(timer)
    this._soon = null
    for (const off of this._offs) off()
    this._media?.close()
    try {
      if (leave) await call(this._shared.callLeave).then(() => this._calls.unlist(this._shared.id))
    } finally {
      this._ended()
      this._calls.gone(
        this._shared.id,
        this,
        this._call.close().catch(() => {})
      )
      close(this._shared).catch((err) => this._calls.me.onerror(err))
    }
  }

  async _rows() {
    if (this.closed) return { mine: null, others: [] }
    const { data: rows } = await get(this._shared.participants)
    const mine = rows.find((row) => row.id === this._device) ?? null
    const on = (row) => row.id !== this._device && row.callId === mine.callId
    return { mine, others: mine ? rows.filter(on) : [] }
  }

  _entry({ id, memberId, audio, video, screen, key }) {
    const connected = !!key && this._call.peers.has(hex(key))
    const waiting = this._met.has(id) ? STATUS.RECONNECTING : STATUS.CONNECTING
    const status = connected ? STATUS.CONNECTED : waiting
    const media = this._media?.entry(id, screen, status) ?? { stream: null, screen: null, status }
    const level = audio && media.status === STATUS.CONNECTED ? (this._levels.get(id) ?? 0) : 0
    return { id, memberId, audio, video, sharing: screen, level, ...media }
  }

  _feed() {
    const rows = []
    for (const [key, port] of this._call.peers) {
      const id = this._keys.get(key)
      if (id) rows.push({ id, port, ...this._signals.get(id)?.sent })
    }
    return rows
  }

  _tell() {
    this._media?.update({ self: this._mine, peers: this._feed() })
    this._changed()
  }

  _moved(key) {
    const id = this._keys.get(key)
    const port = this._call.peers.get(key)
    if (id && port) this._met.add(id)
    this._levels.delete(id)
    if (this._signals.get(id)?.port !== port) this._signals.delete(id)
    this._tell()
  }

  _heard(key, data) {
    const id = this._keys.get(key)
    if (!id) return
    this._signals.set(id, { port: this._call.peers.get(key), sent: { seq: ++this._seq, ...data } })
    this._tell()
  }

  _update() {
    const run = async () => {
      const { mine, others } = await this._rows()
      if (this.closed) return
      if (!mine) return this._drop()
      const now = this._calls.now()
      this._hold(others.filter((row) => !ghost(row, now) && row.key))
      this._mine = lanes(mine)
      this._tell()
      if (now - mine.lastSeenAt >= CALL_DURATIONS.beat) this._pulse()
      clearTimeout(this._ghost)
      const due = others.filter((row) => !ghost(row, now)).map((row) => row.lastSeenAt - now)
      const next = Math.min(...due) + CALL_DURATIONS.ghost
      if (due.length) this._ghost = setTimeout(() => this._update(), next)
    }
    this._updating = inTurn(this._updating, run).catch((err) => this._report(err))
  }

  _hold(seats) {
    const claims = new Map([[hex(this._key), 1]])
    for (const row of seats) claims.set(hex(row.key), (claims.get(hex(row.key)) ?? 0) + 1)
    const live = seats.filter((row) => claims.get(hex(row.key)) === 1)
    this._keys = new Map(live.map((row) => [hex(row.key), row.id]))
    const on = new Set(this._keys.values())
    for (const id of [...this._met, ...this._signals.keys()].filter((id) => !on.has(id))) {
      this._met.delete(id)
      this._signals.delete(id)
    }
    this._call.set(live.map((row) => row.key))
  }

  _schedule() {
    clearTimeout(this._beat)
    this._beat = setTimeout(() => this._pulse(), CALL_DURATIONS.beat)
  }

  async _pulse() {
    if (this._beating || this.closed) return
    this._beating = true
    const beat = this._calls.me.suspended ? null : call(this._shared.callBeat)
    await Promise.resolve(beat).catch((err) => this._report(err))
    this._beating = false
    if (!this.closed) this._schedule()
  }

  _report(err) {
    if (!this.closed) this._calls.me.onerror(err)
  }
}

export { Line, ghost }
