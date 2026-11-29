import AbortController from 'bare-abort-controller'
import hid from 'hypercore-id-encoding'
import b4a from 'b4a'
import safetyCatch from 'safety-catch'

import { CeroError } from '@cero-base/core/errors'
import { can, inTurn, WRITE } from '@cero-base/core/utils'
import { Call } from '@cero-base/core/call'

import { t } from '../lib/spec.js'
import { Ref } from '../lib/refs.js'
import { LANES, wire } from '../lib/line.js'
import { Media, bindings } from '../lib/media.js'
import { after, before, call, del, get, put } from '../lib/operators.js'

/**
 * How often a device on a call beats, how long one stays silent before it is a ghost, how long a
 * call rings once a device sees it, and how old a ring may be when a device first sees it. A test
 * shortens them.
 */
export const durations = {
  beat: 5 * 60 * 1000,
  ghost: 11 * 60 * 1000,
  ring: 45 * 1000,
  fresh: 120 * 1000
}

// how long a quitting app waits for its leaves to reach a peer
const QUIT = 1500
// a negotiation is a handful of signals: the newest this many of each device wait for the UI
const SIGNALS = 32
const DESCRIPTIONS = ['offer', 'answer']
let dials = 0

const refs = {
  calls: t.collection({
    by: t.string,
    rung: t.json,
    denied: t.json,
    ended: t.int,
    endedBy: t.string,
    answered: t.bool
  }),
  participants: t.collection({
    call: t.string,
    member: t.string,
    audio: t.bool,
    video: t.bool,
    at: t.int,
    key: t.string
  }),
  callStart: t.action({ to: t.json, over: t.string, key: t.string }),
  callJoin: t.action({ call: t.string, to: t.json, key: t.string }),
  callLeave: t.action({}),
  callEnd: t.action({ call: t.string }),
  callDeny: t.action({ call: t.string, reason: t.string }),
  callBeat: t.action({}),
  callMute: t.action({ lane: t.string, on: t.bool })
}

const rings = t.collection({
  type: t.string,
  name: t.string,
  by: t.string,
  at: t.int,
  until: t.int
})

/**
 * Calls in the app's handles: who is on one, ringing the members it names, the media between them,
 * and the verbs `dial`, `end`, `mute`, `unmute`, `share`, `unshare`, and `deny` on a ring. Every handle type has them, or the `types` named.
 * The rows change only through the actions it declares, under rules every device runs at apply.
 *
 * @param {{ types?: string[] }} [opts]
 * @returns {import('./index.js').Extension}
 */
export function calls({ types } = {}) {
  return {
    name: 'calls',
    schema(names) {
      const unknown = types?.find((type) => !names.includes(type))
      if (unknown) throw CeroError.INVALID(`calls: '${unknown}' is not a handle type`)
      const typed = Object.fromEntries((types ?? names).map((type) => [type, refs]))
      return { ...typed, local: { rings } }
    },
    setup(me) {
      const handles = me.spec.handles ?? {}
      const typed = Object.keys(handles).filter((type) => handles[type].meta.refs.callStart)
      for (const type of typed) rules(me[type])
      const service = (me._calls = new Calls(me, typed))
      return () => service.close()
    }
  }
}

function rules(room) {
  const refuse = () => {
    throw CeroError.INVALID('a call is written by cero.dial, cero.mute, cero.end and cero.close')
  }
  before(room.calls, refuse)
  before(room.participants, refuse)
  // before the change lands, while the member who leaves may still write
  before(room.members, gone)
  before(room.devices, gone)
  after(room.callStart, start)
  after(room.callJoin, join)
  after(room.callLeave, leave)
  after(room.callEnd, end)
  after(room.callDeny, deny)
  after(room.callBeat, beat)
  after(room.callMute, mute)
}

// the device is the op's writer, never its data; one rule alone decides on the op's time
async function start(ctx) {
  const { row, memberId, device, ts, get, put, set, del } = ctx
  const to = ids(row.to)
  keyed(row.key)
  const { data: rows } = await get('participants')
  let open = rows[0]?.call ?? null
  if (open && row.over === open) {
    // the dialing device judged it dead on its clock: its op's time must agree for every row
    if (rows.some((r) => ts - r.at < durations.ghost)) {
      throw CeroError.INVALID('the call is going: join it')
    }
    for (const r of rows) await del('participants', r.id)
    await set('calls', { id: open, ended: Math.max(...rows.map((r) => r.at)), endedBy: null })
    open = null
  }
  // two that start at once end on one call
  if (open) return enter(ctx, open, to)
  const named = to ?? (await get('members')).data.filter((m) => can(m.role, WRITE)).map((m) => m.id)
  const rung = ringing({}, named, memberId, ts)
  const fresh = { by: memberId, rung, denied: {}, ended: 0, endedBy: null, answered: false }
  const { data: started } = await put('calls', fresh)
  await put('participants', seat(device, started.id, memberId, ts, row.key))
}

async function join(ctx) {
  const { row, get } = ctx
  const to = ids(row.to)
  keyed(row.key)
  const { data: rows } = await get('participants')
  // an answer that lands after the call ended starts nothing
  if (rows[0]?.call !== row.call) throw CeroError.INVALID('the call ended')
  await enter(ctx, row.call, to)
}

async function enter({ row, memberId, device, ts, get, put, set }, id, to) {
  const { data: going } = await get('calls', id)
  const { data: mine } = await get('participants', device)
  const denied = { ...going.denied }
  for (const member of to ?? []) delete denied[member]
  const rung = ringing(going.rung, to ?? [], memberId, ts)
  const answered = going.answered || memberId !== going.by
  if (to?.length || answered !== going.answered) {
    await set('calls', { id, rung, denied, answered })
  }
  // back on the call it is on, a device keeps its flags
  if (mine?.call === id) await set('participants', { id: device, at: ts })
  else await put('participants', seat(device, id, memberId, ts, row.key))
}

async function leave({ memberId, device, ts, get, set, del }) {
  const { data: rows } = await get('participants')
  const mine = rows.find((r) => r.id === device)
  if (!mine) return
  await del('participants', device)
  if (rows.length === 1) await set('calls', { id: mine.call, ended: ts, endedBy: memberId })
}

// the call its device is on, whichever its view named: two that started at once are one call
async function end({ row, memberId, device, ts, get, set, del }) {
  const { data: rows } = await get('participants')
  const mine = rows.find((r) => r.id === device)
  if (!mine) {
    if (rows[0]?.call === row.call) throw CeroError.INVALID('a call is ended from a device on it')
    return
  }
  for (const r of rows) await del('participants', r.id)
  await set('calls', { id: mine.call, ended: ts, endedBy: memberId })
}

async function deny({ row, memberId, ts, get, set, del }) {
  const { data: rows } = await get('participants')
  if (rows[0]?.call !== row.call) return
  const { data: going } = await get('calls', row.call)
  if (!going.rung?.[memberId]) throw CeroError.INVALID('the call does not ring this member')
  const denied = { ...going.denied, [memberId]: row.reason ?? '' }
  // turned down by every member it rang before anyone answered, it is over
  const over = !going.answered && Object.keys(going.rung).every((member) => member in denied)
  if (over) for (const r of rows) await del('participants', r.id)
  await set('calls', { id: row.call, denied, ...(over && { ended: ts, endedBy: memberId }) })
}

async function beat({ device, ts, get, set }) {
  const { data: mine } = await get('participants', device)
  if (mine) await set('participants', { id: device, at: ts })
}

async function mute({ row, device, ts, get, set }) {
  if (!LANES.includes(row.lane)) throw CeroError.INVALID(`a mute names ${LANES.join(' or ')}`)
  const { data: mine } = await get('participants', device)
  if (mine) await set('participants', { id: device, [row.lane]: row.on, at: ts })
}

// a member out of the room or made a reader, or a device out of it, is off the call
async function gone({ op, name, id, row, memberId, ts, get, set, del }) {
  const out = op === 'del' || (name === 'members' && op === 'set' && !can(row.role, WRITE))
  if (!out) return
  const { data: rows } = await get('participants')
  const off = rows.filter((r) => r.member === id || r.id === id)
  for (const r of off) await del('participants', r.id)
  if (off.length && off.length === rows.length) {
    await set('calls', { id: rows[0].call, ended: ts, endedBy: memberId })
  }
}

function ids(to) {
  if (to == null) return null
  if (!Array.isArray(to) || !to.every((id) => typeof id === 'string')) {
    throw CeroError.INVALID('to takes member ids')
  }
  return to
}

// the other devices dial a seat's key: one that is no key would stop each of them
function keyed(key) {
  if (!key) return
  try {
    hid.decode(key)
  } catch {
    throw CeroError.INVALID('a call key is a 32-byte key')
  }
}

function ringing(rung, members, by, at) {
  const out = { ...rung }
  for (const member of members) if (member !== by) out[member] = { by, at }
  return out
}

function seat(device, call, member, ts, key) {
  return { id: device, call, member, audio: true, video: true, at: ts, key: key || null }
}

function ghost(row, now) {
  return now - row.at >= durations.ghost
}

/**
 * This device's calls: one line per room, and the rings of the rooms open here.
 */
export class Calls {
  /**
   * @param {import('../handle/index.js').Context} me
   * @param {string[]} types  The handle types with calls.
   */
  constructor(me, types) {
    this.me = me
    this.types = new Set(types)
    // this device's clock, which every local judgement reads
    this.now = () => Date.now()
    /** @type {Map<string, Promise<Line>>} */
    this.lines = new Map()
    /** @private */
    this._closed = false
    /** @private */
    this._timer = null
    /** @private */
    this._rings = null
    // by room: the ring this device saw and when it stops ringing, on this device's clock
    /** @private @type {Map<string, { key: string, until: number }>} */
    this._seen = new Map()
    // by room: the transport of a line that closed, still letting its key pair go
    /** @private @type {Map<string, Promise<void>>} */
    this._hangups = new Map()
    /** @private */
    this._onhandle = (room) => this.types.has(room.type) && this._follow(room)
    me.on('handle', this._onhandle)
    this._expire()
  }

  /**
   * @param {import('../handle/index.js').Context} room
   * @param {{ to?: string[] | null, stream?: MediaStream | null }} [opts]
   * @returns {Promise<Line>}
   */
  async dial(room, { to = null, stream = null } = {}) {
    if (!room.parent || !this.types.has(room.type)) {
      throw CeroError.INVALID('dial takes a handle of a type with calls')
    }
    if (to !== null) {
      if (!Array.isArray(to) || !to.every((id) => typeof id === 'string')) {
        throw CeroError.INVALID('to takes member ids')
      }
      for (const id of to) {
        if (!(await get(room.members, id)).data) throw CeroError.UNKNOWN('member', id)
      }
    }
    const was = this.lines.get(room.id)
    const line = was && (await was.catch(() => null))
    if (line && !line.closed) {
      if (to) await line._add(to)
      return line
    }
    if (this.lines.get(room.id) !== was) return this.dial(room, { to, stream })
    const opening = this._open(room, to, stream, line)
    this.lines.set(room.id, opening)
    opening.catch(() => this.lines.get(room.id) === opening && this.lines.delete(room.id))
    return opening
  }

  // the ring a member turns down: her devices stop ringing, the call goes on for the others
  /** @param {import('../handle/index.js').Context} room @param {string} reason */
  async deny(room, reason) {
    const { data: rows } = await get(room.participants)
    if (rows.length) await call(room.callDeny, { call: rows[0].call, reason })
  }

  // the room's line, or every line on the root, leaves before it closes
  /** @param {import('../handle/index.js').Context} ctx */
  async hangup(ctx) {
    const rooms = []
    for (const id of ctx.parent ? [ctx.id] : [...this.lines.keys()]) {
      const line = await this.lines.get(id)?.catch(() => null)
      if (!line || line.closed) continue
      rooms.push(line._room)
      await line.close().catch((err) => this.me._onerror(err))
    }
    if (ctx.parent || !rooms.length) return
    // the app quits: without its leaves, the others see it until it is a ghost
    const held = rooms.map((room) => room.store.held())
    await within(held, QUIT)
  }

  close() {
    this._closed = true
    clearTimeout(this._timer)
    this.me.off('handle', this._onhandle)
  }

  /** @private */
  _gone(line, hangup) {
    const id = line._room.id
    this.lines.get(id)?.then(
      (open) => open === line && this.lines.delete(id),
      () => {}
    )
    const done = hangup.then(() => this._hangups.get(id) === done && this._hangups.delete(id))
    this._hangups.set(id, done)
  }

  // decided on this device's clock: a call someone is heard on is joined, any other is started anew
  /** @private */
  async _open(room, to, stream, last) {
    await last?._closing?.catch(() => {})
    // a key pair holds one transport at a time
    await this._hangups.get(room.id)
    const device = hid.encode(room.store.writerKey)
    // the same on every dial of this room on this device, a crash and rejoin too
    const keyPair = await room.store.store.createKeyPair(`cero/call/${room.id}`)
    const key = hid.encode(keyPair.publicKey)
    const read = async () => {
      const { data: rows } = await get(room.participants)
      const now = this.now()
      const live = rows.filter((r) => r.id !== device && !ghost(r, now))
      return { rows, live, mine: rows.some((r) => r.id === device) }
    }
    let { rows, live, mine } = await read()
    if (mine && !live.length) {
      // back from a crash with nobody heard on its call, it leaves that call first
      await call(room.callLeave)
      ;({ rows, live, mine } = await read())
    }
    if (!live.length) await call(room.callStart, { to, over: rows[0]?.call ?? null, key })
    else if (!mine || to) await call(room.callJoin, { call: live[0].call, to, key })
    return new Line(this, room, device, stream, keyPair)
  }

  /** @private */
  _follow(room) {
    const ring = () => this._queue(() => this._ring(room))
    room._onclose(room.store.onUpdate('participants', ring))
    ring()
  }

  /** @private */
  _queue(fn) {
    this._rings = inTurn(this._rings, fn).catch((err) => {
      if (err.code !== 'CLOSED') this.me._onerror(err)
    })
  }

  // a call rings this member's devices while its ringer is on it and none of them answered or
  // turned it down, for the ring time from when this device first saw it
  /** @private */
  async _ring(room) {
    const me = this.me.identity.id
    const now = this.now()
    const { data: rows } = await get(room.participants)
    const { data: going } = rows.length ? await get(room.calls, rows[0].call) : { data: null }
    const rang = going?.rung?.[me]
    let until = 0
    if (
      rang &&
      !(me in (going.denied ?? {})) &&
      !rows.some((r) => r.member === me) &&
      rows.some((r) => r.member === rang.by)
    ) {
      const key = `${going.id}/${rang.at}`
      if (this._seen.get(room.id)?.key !== key) {
        const fresh = now - rang.at < durations.fresh
        this._seen.set(room.id, { key, until: fresh ? now + durations.ring : 0 })
      }
      until = this._seen.get(room.id).until
    }
    const { data: was } = await get(this.me.local.rings, room.id)
    if (until <= now) {
      if (was) await del(this.me.local.rings, room.id)
      return
    }
    const { data: entry } = await get(this.me.handles, room.id)
    const name = entry?.name ?? null
    const ring = { id: room.id, type: room.type, name, by: rang.by, at: rang.at, until }
    if (was && Object.keys(ring).every((k) => was[k] === ring[k])) return
    await put(this.me.local.rings, ring)
    this._expire()
  }

  // a ring goes at its end, whichever room it is of and whether it is open here
  /** @private */
  _expire() {
    this._queue(async () => {
      clearTimeout(this._timer)
      const { data } = await get(this.me.local.rings)
      const now = this.now()
      let next = Infinity
      for (const ring of data) {
        if (ring.until <= now) await del(this.me.local.rings, ring.id)
        else next = Math.min(next, ring.until)
      }
      if (next !== Infinity && !this._closed) {
        this._timer = setTimeout(() => this._expire(), next - now)
      }
    })
  }
}

/**
 * This device on a room's call. Its state is the room's rows; it closes when its own row goes. It
 * holds a connection to each other device on the call, and with WebRTC here, the media over them.
 */
export class Line {
  /**
   * @param {Calls} calls
   * @param {import('../handle/index.js').Context} room
   * @param {string} device  This device's id in the room, its `participants` row.
   * @param {MediaStream | null} stream
   * @param {{ publicKey: Uint8Array, secretKey: Uint8Array }} keyPair  This device's key pair on the room's calls.
   */
  constructor(calls, room, device, stream, keyPair) {
    // one per dial: what is left of a line that closed never reaches the next one in its room
    this.id = `${room.id}/${device}/${++dials}`
    this.audio = new Ref(this, 'audio', 'lane')
    this.video = new Ref(this, 'video', 'lane')
    this.screen = new Ref(this, 'screen', 'lane')
    this.peers = new Ref(this, 'peers', 'collection')
    this.spec = wire
    this.closed = false
    /** @private */
    this._calls = calls
    /** @private */
    this._room = room
    /** @private */
    this._device = device
    /** @private */
    this._stream = stream
    /** @private */
    this._ac = new AbortController()
    /** @private */
    this._owned = new Set()
    /** @private */
    this._fns = new Set()
    /** @private */
    this._feeds = new Set()
    // what the UI's WebRTC reads: the port of each device and what it sent
    /** @private */
    this._bridge = new Ref(this, '_bridge', 'single')
    /** @private */
    this._live = {
      peers: { get: () => this._peers(), watch: (fn) => this._onPeers(fn) },
      _bridge: { get: () => ({ data: this._state() }), watch: (fn) => this._onFeed(fn) }
    }
    /** @private */
    this._key = hid.encode(keyPair.publicKey)
    // the other devices, call key in hex to device id
    /** @private @type {Map<string, string>} */
    this._keys = new Map()
    // the devices this one has reached since they came on the call
    /** @private @type {Set<string>} */
    this._met = new Set()
    /** @private @type {Array<{ seq: number, id: string, port: number, data: import('../lib/media.js').Signal }>} */
    this._signals = []
    /** @private */
    this._seq = 0
    // this device's own row, which a UI that starts over takes its mutes from
    /** @private @type {{ audio: boolean, video: boolean } | null} */
    this._lanes = null
    const { dht, relayThrough } = room.network
    /** @private */
    this._call = new Call({ dht, keyPair, id: room.id, relayThrough })
    this._call.on('peer', (key) => this._moved(key))
    this._call.on('peer-close', (key) => this._moved(key))
    this._call.on('signal', (key, data) => this._heard(key, data))
    this._call.ready().catch((err) => this._report(err))
    const webrtc = bindings(calls.me._opts.webrtc)
    /** @private */
    this._media = webrtc
      ? new Media(webrtc, {
          send: (id, port, data) => this._signal(id, port, data),
          onchange: () => this._changed(),
          onerror: (err) => this._report(err)
        })
      : null
    this._media?.share(stream)
    /** @private */
    this._sleeping = null
    /** @private @type {Promise<void> | null} */
    this._closing = null
    /** @private */
    this._updating = null
    /** @private */
    this._beat = null
    /** @private */
    this._beating = false
    /** @private */
    this._ghost = null
    const me = calls.me
    // each status is the app going to the background or back
    const status = () => {
      const asleep = me._sus.suspended
      const step = () => (asleep ? this._call.suspend() : this._call.resume())
      this._sleeping = inTurn(this._sleeping, step).catch((err) => this._report(err))
      if (!asleep) this._update()
    }
    me.on('status', status)
    /** @private */
    this._offs = [
      room.store.onUpdate('participants', () => this._update()),
      () => me.off('status', status)
    ]
    // the room stays open while the call goes
    room._hold()
    this._schedule()
    this._update()
  }

  /** @returns {AbortSignal} fires when the line closes */
  get signal() {
    return this._ac.signal
  }

  /**
   * Tie a watch to the line: it ends when the line closes.
   *
   * @template {import('streamx').Readable} T
   * @param {T} stream
   * @returns {T}
   */
  own(stream) {
    if (this.closed) {
      stream.push(null)
      return stream
    }
    this._owned.add(stream)
    stream.once('close', () => this._owned.delete(stream))
    return stream
  }

  /** Leave the call: it goes on for the others, and ends with the last device on it. */
  close() {
    return (this._closing ??= this._shut(true))
  }

  /** @private */
  async _finish() {
    const { mine } = await this._rows()
    if (!mine) throw CeroError.CLOSED('Line')
    await call(this._room.callEnd, { call: mine.call })
  }

  // a dial with `to` on a line open already rings them too
  /** @private */
  async _add(to) {
    const { mine } = await this._rows()
    if (!mine) throw CeroError.CLOSED('Line')
    await call(this._room.callJoin, { call: mine.call, to, key: this._key })
  }

  // the local tracks at once, then the flag every device sees
  /** @private */
  async _lane(lane, on) {
    if (this.closed) throw CeroError.CLOSED('Line')
    this._media?.lane(lane, on)
    await call(this._room.callMute, { lane, on })
  }

  /** @private */
  async _share(kind, stream) {
    if (this.closed) throw CeroError.CLOSED('Line')
    if (kind === 'screen') this._media?.present(stream)
    else this._media?.share(stream)
  }

  // from the UI's WebRTC, for the device on that port: one that moved on since drops it
  /** @private */
  _signal(id, port, data) {
    const key = this._at(id, port)
    if (key) this._call.signal(key, data)
  }

  /** @private */
  _at(id, port) {
    for (const [key, peer] of this._keys) {
      if (peer === id && this._call.peers.get(key) === port) return key
    }
    return null
  }

  /** @private */
  _drop() {
    return (this._closing ??= this._shut(false))
  }

  /** @private */
  async _shut(leave) {
    this.closed = true
    clearTimeout(this._beat)
    clearTimeout(this._ghost)
    for (const off of this._offs) off()
    this._media?.close()
    try {
      if (leave) await call(this._room.callLeave)
    } finally {
      this._fns.clear()
      this._feeds.clear()
      for (const stream of [...this._owned]) stream.push(null)
      this._ac.abort()
      // not awaited: offline it can take long, and only the next line on this key pair needs it done
      this._calls._gone(this, this._call.close().catch(safetyCatch))
      if (!this._room.closing) this._room.close().catch((err) => this._calls.me._onerror(err))
    }
  }

  /** @private */
  async _rows() {
    if (this.closed) return { mine: null, others: [] }
    const { data: rows } = await get(this._room.participants)
    const mine = rows.find((r) => r.id === this._device) ?? null
    const others = mine ? rows.filter((r) => r.id !== this._device && r.call === mine.call) : []
    return { mine, others }
  }

  /** @private */
  async _peers() {
    const now = this._calls.now()
    const { others } = await this._rows()
    const data = others.filter((r) => !ghost(r, now)).map((r) => this._entry(r))
    return { data, total: data.length, size: data.length }
  }

  // with no WebRTC here, connected is the connection to it
  /** @private */
  _entry({ id, member, audio, video, key }) {
    const connected = !!key && this._call.peers.has(hex(key))
    const media = this._media?.entry(id) ?? { stream: null, screen: null, connected }
    // reached before and not now: it is coming back, not arriving
    return { id, member, audio, video, reconnecting: !connected && this._met.has(id), ...media }
  }

  /** @private */
  _onPeers(fn) {
    this._fns.add(fn)
    return () => this._fns.delete(fn)
  }

  /** @private */
  _onFeed(fn) {
    this._feeds.add(fn)
    return () => this._feeds.delete(fn)
  }

  /** @private */
  _changed() {
    for (const fn of this._fns) fn()
  }

  /** @private */
  _state() {
    const peers = []
    for (const [key, port] of this._call.peers) {
      const id = this._keys.get(key)
      if (id) peers.push({ id, port })
    }
    return { self: this._device, lanes: this._lanes, peers, signals: this._signals }
  }

  /** @private */
  _tell() {
    this._media?.update(this._state())
    for (const fn of this._feeds) fn()
    this._changed()
  }

  // a device's port opened, moved or closed: what it sent on the one before is moot
  /** @private */
  _moved(key) {
    const id = this._keys.get(key)
    const port = this._call.peers.get(key)
    if (id && port) this._met.add(id)
    this._signals = this._signals.filter((s) => s.id !== id || s.port === port)
    this._tell()
  }

  /** @private */
  _heard(key, sent) {
    const id = this._keys.get(key)
    const data = signalOf(sent)
    if (!id || !data) return
    const port = this._call.peers.get(key)
    this._signals.push({ seq: ++this._seq, id, port, data })
    const theirs = this._signals.filter((s) => s.id === id)
    if (theirs.length > SIGNALS) this._signals.splice(this._signals.indexOf(theirs[0]), 1)
    this._tell()
  }

  // the rows moved, the app came back, or a peer turned ghost on this device's clock
  /** @private */
  _update() {
    const run = async () => {
      if (this.closed) return
      const { mine, others } = await this._rows()
      if (!mine) return this._drop()
      const now = this._calls.now()
      // a key two seats claim, or this device's own, is held for neither: whose it is cannot be told
      const claims = new Map([[hex(this._key), 1]])
      const seats = others.filter((r) => !ghost(r, now) && r.key)
      for (const r of seats) claims.set(hex(r.key), (claims.get(hex(r.key)) ?? 0) + 1)
      const live = seats.filter((r) => claims.get(hex(r.key)) === 1)
      this._keys = new Map(live.map((r) => [hex(r.key), r.id]))
      const held = new Set(this._keys.values())
      for (const id of this._met) if (!held.has(id)) this._met.delete(id)
      // what a device sent goes with it: back on the same port, it starts from nothing
      this._signals = this._signals.filter((s) => held.has(s.id))
      this._lanes = { audio: mine.audio, video: mine.video }
      this._call.set(live.map((r) => r.key))
      this._tell()
      // a row a sleep or a crash left stale is beaten at once
      if (now - mine.at >= durations.beat) this._pulse()
      clearTimeout(this._ghost)
      const due = others.filter((r) => !ghost(r, now)).map((r) => r.at + durations.ghost - now)
      if (due.length) this._ghost = setTimeout(() => this._update(), Math.min(...due))
    }
    this._updating = inTurn(this._updating, run).catch((err) => this._report(err))
  }

  /** @private */
  _schedule() {
    clearTimeout(this._beat)
    this._beat = setTimeout(() => this._pulse(), durations.beat)
  }

  // one beat at a time, none while the app is in the background
  /** @private */
  async _pulse() {
    if (this._beating || this.closed) return
    if (!this._calls.me._sus.suspended) {
      this._beating = true
      try {
        await call(this._room.callBeat)
      } catch (err) {
        this._report(err)
      } finally {
        this._beating = false
      }
    }
    if (!this.closed) this._schedule()
  }

  /** @private */
  _report(err) {
    if (!this.closed) this._calls.me._onerror(err)
  }
}

function hex(key) {
  return b4a.toString(hid.decode(key), 'hex')
}

// what another device sent, in the one shape the UI's WebRTC reads; anything else is dropped
function signalOf(sent) {
  if (sent === null || typeof sent !== 'object') return null
  const { description, screen } = sent
  const data = {}
  if (DESCRIPTIONS.includes(description?.type) && typeof description.sdp === 'string') {
    data.description = { type: description.type, sdp: description.sdp }
  }
  if (typeof screen === 'boolean') data.screen = screen
  return Object.keys(data).length ? data : null
}

function within(promises, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    Promise.allSettled(promises).then(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}
