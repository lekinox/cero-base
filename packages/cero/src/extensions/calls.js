import AbortController from 'bare-abort-controller'
import hid from 'hypercore-id-encoding'
import b4a from 'b4a'
import safetyCatch from 'safety-catch'

import { CeroError } from '@cero-base/core/errors'
import { can, inTurn, WRITE } from '@cero-base/core/utils'
import { Call } from '@cero-base/core/call'

import { t } from '../lib/spec.js'
import { Ref } from '../lib/refs.js'
import { LANES, muted, wire } from '../lib/line.js'
import { Media, bindings, LOUDEST, durations as sampling } from '../lib/media.js'
import { after, before, call, close, del, get, open, put, supports } from '../lib/operators.js'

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
// what a device's row says of it: its microphone, its camera, its screen
const FLAGS = [...LANES, 'screen']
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
    key: t.string,
    screen: t.bool
  }),
  callStart: t.action({ to: t.json, over: t.string, key: t.string, off: t.json }),
  callJoin: t.action({ call: t.string, to: t.json, key: t.string, off: t.json }),
  callLeave: t.action({}),
  callEnd: t.action({ call: t.string }),
  callDeny: t.action({ call: t.string, reason: t.string }),
  callBeat: t.action({}),
  callLane: t.action({ lane: t.string, on: t.bool })
}

const rings = t.collection({
  type: t.string,
  name: t.string,
  by: t.string,
  at: t.int,
  until: t.int
})

// a room this device holds a seat in on its call, as last seen here: a crash leaves it listed
const lines = t.collection({
  type: t.string,
  name: t.string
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
      return { ...typed, local: { rings, lines } }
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
  after(room.callLane, lane)
}

// the device is the op's writer, never its data; one rule alone decides on the op's time
async function start(ctx) {
  const { row, memberId, device, ts, get, put, set, del } = ctx
  const to = ids(row.to)
  keyed(row.key)
  const { data: rows } = await get('participants')
  let open = rows[0]?.call ?? null
  // the dialing device judged it dead on its clock: it ends where its op's time agrees for every row
  if (open && row.over === open && rows.every((r) => ts - r.at >= durations.ghost)) {
    for (const r of rows) await del('participants', r.id)
    await set('calls', { id: open, ended: Math.max(...rows.map((r) => r.at)), endedBy: null })
    open = null
  }
  // two that start at once end on one call, and so does a start over a call that is going
  if (open) return enter(ctx, open, to)
  const named = to ?? (await get('members')).data.filter((m) => can(m.role, WRITE)).map((m) => m.id)
  const rung = ringing({}, named, memberId, ts)
  const fresh = { by: memberId, rung, denied: {}, ended: 0, endedBy: null, answered: false }
  const { data: started } = await put('calls', fresh)
  await put('participants', seat(device, started.id, memberId, ts, row.key, down(row.off)))
}

async function join(ctx) {
  const { row, get } = ctx
  const to = ids(row.to)
  keyed(row.key)
  const { id } = await meant(get, row.call)
  // an answer that lands after the call ended starts nothing
  if (!id) throw CeroError.INVALID('the call ended')
  await enter(ctx, id, to)
}

// the call a write means: the one going, when it names it or one that never was. A call with no
// row never was one: its start folded into another made at once, and that one is the call
async function meant(get, named) {
  const { data: rows } = await get('participants')
  const id = rows[0]?.call
  if (!id || (id !== named && (await get('calls', named)).data)) return { rows }
  return { id, rows }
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
  const off = down(row.off)
  // back on the call it is on, a device keeps its flags: a lane its stream has off goes off, none on
  const dark = Object.fromEntries(off.map((lane) => [lane, false]))
  if (mine?.call === id) await set('participants', { id: device, at: ts, ...dark })
  else await put('participants', seat(device, id, memberId, ts, row.key, off))
}

// the lanes a device starts with off
function down(off) {
  if (off == null) return []
  if (!Array.isArray(off) || !off.every((lane) => LANES.includes(lane))) {
    throw CeroError.INVALID(`off takes ${LANES.join(' or ')}`)
  }
  return off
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
  const { id, rows } = await meant(get, row.call)
  if (!id) return
  const { data: going } = await get('calls', id)
  if (!going.rung?.[memberId]) {
    // a ring that folded into a call that never rang this member turns nothing down
    if (id !== row.call) return
    throw CeroError.INVALID('the call does not ring this member')
  }
  const denied = { ...going.denied, [memberId]: row.reason ?? '' }
  // turned down by every member it rang before anyone answered, it is over
  const over = !going.answered && Object.keys(going.rung).every((member) => member in denied)
  if (over) for (const r of rows) await del('participants', r.id)
  await set('calls', { id, denied, ...(over && { ended: ts, endedBy: memberId }) })
}

async function beat({ device, ts, get, set }) {
  const { data: mine } = await get('participants', device)
  if (mine) await set('participants', { id: device, at: ts })
}

// a device's microphone, camera or screen, on or off: its row says it to every device
async function lane({ row, device, ts, get, set }) {
  if (!FLAGS.includes(row.lane)) throw CeroError.INVALID(`a lane is ${FLAGS.join(', ')}`)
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

function seat(device, call, member, ts, key, off) {
  const lanes = { audio: !off.includes('audio'), video: !off.includes('video'), screen: false }
  return { id: device, call, member, ...lanes, at: ts, key: key || null }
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
    // by room: one held open here because a crash left it listed, until its seat goes
    /** @private @type {Map<string, import('../handle/index.js').Context>} */
    this._kept = new Map()
    /** @private */
    this._onhandle = (room) => this.types.has(room.type) && this._follow(room)
    me.on('handle', this._onhandle)
    this._expire()
    this._queue(() => this._resume())
  }

  // a room a crash left listed is opened here, so the list follows its call with no room opened by the app
  /** @private */
  async _resume() {
    await this.me.ready()
    const { data } = await get(this.me.local.lines)
    for (const { id, type } of data) {
      if (this._closed) return
      try {
        this._kept.set(id, await open(this.me[type], { id }))
      } catch (err) {
        if (err.code !== 'UNKNOWN') throw err
        // left for good while away
        await del(this.me.local.lines, id)
      }
    }
  }

  // the room is listed while this device holds a seat on its call
  /** @private */
  async _mark(room) {
    const key = room.store.writerKey
    const seat = key && (await get(room.participants, hid.encode(key))).data
    const { data: was } = await get(this.me.local.lines, room.id)
    if (seat) {
      const { data: entry } = await get(this.me.handles, room.id)
      const name = entry?.name ?? null
      if (was?.name !== name || !was) {
        await put(this.me.local.lines, { id: room.id, type: room.type, name })
      }
      return
    }
    if (was) await del(this.me.local.lines, room.id)
    const kept = this._kept.get(room.id)
    if (kept && this._kept.delete(room.id)) await close(kept)
  }

  /** @private */
  async _unlist(id) {
    const { data: was } = await get(this.me.local.lines, id)
    if (was) await del(this.me.local.lines, id)
  }

  /**
   * @param {import('../handle/index.js').Context} room
   * @param {{ to?: string[] | null, stream?: MediaStream | null }} [opts]
   * @returns {Promise<Line>}
   */
  async dial(room, { to = null, stream = null, off = muted(stream) } = {}) {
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
    if (this.lines.get(room.id) !== was) return this.dial(room, { to, stream, off })
    const opening = this._open(room, to, stream, line, off)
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
  async _open(room, to, stream, last, off) {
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
      return { rows, live, mine: rows.find((r) => r.id === device) }
    }
    let { rows, live, mine } = await read()
    if (mine && !live.length) {
      // back from a crash with nobody heard on its call, it leaves that call first
      await call(room.callLeave)
      ;({ rows, live, mine } = await read())
    }
    // what starts off rides with the start or the join where the room has that field, and follows
    // it where it does not yet
    const rides = off.length > 0 && (await supports(room.callStart, 'off'))
    const dark = rides ? { off } : {}
    if (!live.length) await call(room.callStart, { to, over: rows[0]?.call ?? null, key, ...dark })
    else await call(room.callJoin, { call: live[0].call, to, key, ...dark })
    if (!rides) for (const lane of off) await call(room.callLane, { lane, on: false })
    // back on its seat with a new line, which shares no screen: one its row still shows is taken down
    if (mine?.screen) await call(room.callLane, { lane: 'screen', on: false })
    return new Line(this, room, device, stream, keyPair)
  }

  /** @private */
  _follow(room) {
    const step = async () => {
      await this._ring(room)
      await this._mark(room)
    }
    const ring = () => this._queue(step)
    room._onclose(room.store.onUpdate('participants', ring))
    ring()
  }

  /** @private */
  _queue(fn) {
    // a step under way as the app closes finds its stores closed: that is no error to report
    this._rings = inTurn(this._rings, fn).catch((err) => {
      if (err.code !== 'CLOSED' && !this._closed) this.me._onerror(err)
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
    this.spec = wire(room.spec)
    const { refs } = this.spec.meta
    this.peers = new Ref(this, 'peers', 'collection', refs.peers.schema)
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
    // what a UI reads beside the peers: this device's lanes, and for its WebRTC each device's port
    /** @private */
    this._lanes = new Ref(this, '_lanes', 'single', refs._lanes.schema)
    /** @private */
    this._ports = new Ref(this, '_ports', 'collection', refs._ports.schema)
    // a lane reads as on or off, as this device's row shows it
    const lane = (name) => ({
      get: async () => ({ data: (await this._rows()).mine?.[name] ?? null }),
      watch: (fn) => this._onPeers(fn)
    })
    /** @private */
    this._live = {
      peers: { get: () => this._peers(), watch: (fn) => this._onPeers(fn) },
      audio: lane('audio'),
      video: lane('video'),
      screen: lane('screen'),
      _lanes: { get: () => this._own(), watch: (fn) => this._onPeers(fn) },
      _ports: { get: () => ({ data: this._feed() }), watch: (fn) => this._onFeed(fn) }
    }
    /** @private */
    this._key = hid.encode(keyPair.publicKey)
    // the other devices, call key in hex to device id
    /** @private @type {Map<string, string>} */
    this._keys = new Map()
    // the devices this one has reached since they came on the call
    /** @private @type {Set<string>} */
    this._met = new Set()
    // the description each device sent last, and the port it came on
    /** @private @type {Map<string, { port: number, sent: { seq: number } & import('../lib/media.js').Signal }>} */
    this._signals = new Map()
    /** @private */
    this._seq = 0
    // how loud each device says it speaks, kept in memory only
    /** @private @type {Map<string, number>} */
    this._levels = new Map()
    // the app hears of a level at once, then once a round at most, whatever the devices send
    /** @private @type {ReturnType<typeof setTimeout> | null} */
    this._soon = null
    /** @private */
    this._late = false
    // this device's lanes as its row shows them, which a UI that starts over takes its mutes from
    /** @private @type {import('../lib/media.js').Bridge['self']} */
    this._mine = null
    const { dht, relayThrough } = room.network
    /** @private */
    this._call = new Call({ dht, keyPair, id: room.id, relayThrough })
    this._call.on('peer', (key) => this._moved(key))
    this._call.on('peer-close', (key) => this._moved(key))
    this._call.on('signal', (key, data) => this._heard(key, data))
    this._call.on('level', (key, level) => this._voice(key, level))
    this._call.ready().catch((err) => this._report(err))
    const webrtc = bindings(calls.me._opts.webrtc)
    /** @private */
    this._media = webrtc
      ? new Media(webrtc, {
          send: (id, port, data) => this._signal(id, port, data),
          onchange: () => this._changed(),
          onerror: (err) => this._report(err),
          onlevel: (level) => this._say(level)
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
    await call(this._room.callLane, { lane, on })
  }

  /** @private */
  async _share(kind, stream) {
    if (this.closed) throw CeroError.CLOSED('Line')
    if (kind !== 'screen') return this._media?.share(stream)
    // with no WebRTC here there is no screen to show; taking one down is for any side to say
    if (!this._media && stream) return
    this._media?.present(stream)
    await call(this._room.callLane, { lane: 'screen', on: !!stream })
  }

  // from the UI's WebRTC, for the device on that port: one that moved on since drops it
  /** @private */
  _signal(id, port, data) {
    const key = this._at(id, port)
    if (key) this._call.signal(key, data)
  }

  // how loud this device speaks, from the UI's WebRTC, to every device on the call
  /** @private */
  _say(level) {
    if (!this.closed) this._call.level(level)
  }

  /** @private */
  _voice(key, level) {
    const id = this._keys.get(key)
    if (!id || level > LOUDEST) return
    this._levels.set(id, level)
    if (this._soon) this._late = true
    else this._sound()
  }

  // the app hears of a level at once, and of those that come within the round after it once, at its end
  /** @private */
  _sound() {
    this._late = false
    this._changed()
    this._soon = setTimeout(() => {
      this._soon = null
      if (this._late) this._sound()
    }, sampling.sample)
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
    clearTimeout(this._soon)
    this._soon = null
    for (const off of this._offs) off()
    this._media?.close()
    try {
      if (leave) {
        await call(this._room.callLeave)
        // unlisted with the leave: an app that quits may close before the room's rows are followed
        await this._calls._unlist(this._room.id)
      }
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

  /** @private */
  async _own() {
    const { mine } = await this._rows()
    return { data: mine && lanes(mine) }
  }

  // with no WebRTC here, connected is the connection to it
  /** @private */
  _entry({ id, member, audio, video, screen, key }) {
    const connected = !!key && this._call.peers.has(hex(key))
    const media = this._media?.entry(id, screen) ?? { stream: null, screen: null, connected }
    // reached before and not now: it is coming back, not arriving
    const reconnecting = !connected && this._met.has(id)
    // heard only while it is: a level from before its connection dropped is not shown
    const level = audio && media.connected ? (this._levels.get(id) ?? 0) : 0
    return { id, member, audio, video, sharing: screen, reconnecting, level, ...media }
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

  // the port of each device reached, with the description it sent last on it
  /** @private */
  _feed() {
    const rows = []
    for (const [key, port] of this._call.peers) {
      const id = this._keys.get(key)
      if (id) rows.push({ id, port, ...this._signals.get(id)?.sent })
    }
    return rows
  }

  /** @private */
  _tell() {
    this._media?.update({ self: this._mine, peers: this._feed() })
    for (const fn of this._feeds) fn()
    this._changed()
  }

  // a device's port opened, moved or closed: what it sent on the one before is moot
  /** @private */
  _moved(key) {
    const id = this._keys.get(key)
    const port = this._call.peers.get(key)
    if (id && port) this._met.add(id)
    // silent until it says otherwise on the new one, as it does once it opens
    this._levels.delete(id)
    if (this._signals.get(id)?.port !== port) this._signals.delete(id)
    this._tell()
  }

  /** @private */
  _heard(key, data) {
    const id = this._keys.get(key)
    if (!id) return
    const port = this._call.peers.get(key)
    // a newer offer starts that connection over, and a connection takes one answer: the last is enough
    this._signals.set(id, { port, sent: { seq: ++this._seq, ...data } })
    this._tell()
  }

  // the rows moved, the app came back, or a peer turned ghost on this device's clock
  /** @private */
  _update() {
    const run = async () => {
      if (this.closed) return
      const { mine, others } = await this._rows()
      // closed while its rows were read: no timer is armed past its close
      if (this.closed) return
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
      for (const id of this._signals.keys()) if (!held.has(id)) this._signals.delete(id)
      this._mine = lanes(mine)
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

function lanes({ id, audio, video, screen }) {
  return { id, audio, video, screen }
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
