import hid from 'hypercore-id-encoding'
import { CeroError } from '@cero-base/core/errors'
import { inTurn } from '@cero-base/core/utils'
import { Line, ghost } from './line.js'
import { muted } from './lanes.js'
import { touched } from '../lib/changes.js'
import { call, del, get, put } from '../operators/crud.js'
import { close } from '../operators/close.js'
import { open } from '../operators/open.js'
import { supports } from '../operators/supports.js'
import { CALL_DURATIONS } from '../lib/constants.js'

class Calls {
  constructor(me, types) {
    this.me = me
    this.types = new Set(types)
    this.lines = new Map()
    this.now = () => Date.now()
    this._closed = false
    this._timer = null
    this._rings = null
    this._seen = new Map()
    this._hangups = new Map()
    this._kept = new Map()
    this._expire()
    this._queue(() => this._resume())
  }

  follow(ctx) {
    if (!this.types.has(ctx.type)) return null
    const step = () => this._queue(() => this._ring(ctx).then(() => this._mark(ctx)))
    const off = touched(ctx.database, 'participants', step)
    step()
    return () => {
      off()
      return this._hangup(ctx.id)
    }
  }

  async dial(ctx, { to = null, stream = null, off = muted(stream) } = {}) {
    if (!this.types.has(ctx.type)) throw CeroError.INVALID('no calls in this context')
    for (const id of ids(to) ?? []) {
      if (!(await get(ctx.members, id)).data) throw CeroError.UNKNOWN('member', id)
    }
    const was = this.lines.get(ctx.id)
    const line = was && (await was.catch(() => null))
    if (line && !line.closed) {
      if (to) await line.ring(to)
      return line
    }
    if (this.lines.get(ctx.id) !== was) return this.dial(ctx, { to, stream, off })
    const opening = this._open(ctx, to, stream, line, off)
    this.lines.set(ctx.id, opening)
    opening.catch(() => this.lines.get(ctx.id) === opening && this.lines.delete(ctx.id))
    return opening
  }

  async deny(ctx, reason) {
    const { data: rows } = await get(ctx.participants)
    if (rows.length) await call(ctx.callDeny, { call: rows[0].call, reason })
  }

  gone(id, line, hangup) {
    const listed = this.lines.get(id) ?? Promise.resolve()
    listed.then((on) => on === line && this.lines.delete(id)).catch(() => {})
    const done = hangup.then(() => this._hangups.get(id) === done && this._hangups.delete(id))
    this._hangups.set(id, done)
  }

  async unlist(id) {
    const { lines } = this.me.local
    if ((await get(lines, id)).data) await del(lines, id)
  }

  async close() {
    this._closed = true
    clearTimeout(this._timer)
    const left = await Promise.all([...this.lines.keys()].map((id) => this._hangup(id)))
    const held = left.filter(Boolean).map((line) => line.held())
    if (held.length) await within(held, CALL_DURATIONS.quit)
  }

  async _hangup(id) {
    const line = await this.lines.get(id)?.catch(() => null)
    if (!line || line.closed) return null
    await line.close().catch((err) => this.me.onerror(err))
    return line
  }

  async _resume() {
    await this.me.ready()
    const { lines } = this.me.local
    for (const { id, type } of (await get(lines)).data) {
      const gone = (err) =>
        err.code === 'UNKNOWN' ? del(lines, id).then(() => null) : Promise.reject(err)
      const kept = await open(this.me[type], { id }).catch(gone)
      if (kept) this._kept.set(id, kept)
    }
  }

  async _mark(ctx) {
    const { local, handles } = this.me
    const key = ctx.database.writerKey
    const seat = (await get(ctx.participants, hid.encode(key))).data
    const { data: was } = await get(local.lines, ctx.id)
    if (!seat) {
      if (was) await del(local.lines, ctx.id)
      const kept = this._kept.get(ctx.id)
      return kept && this._kept.delete(ctx.id) && close(kept)
    }
    const name = (await get(handles, ctx.id)).data?.name ?? null
    if (!was || was.name !== name) await put(local.lines, { id: ctx.id, type: ctx.type, name })
  }

  async _open(ctx, to, stream, last, off) {
    await last?.close().catch(() => {})
    await this._hangups.get(ctx.id)
    const device = hid.encode(ctx.database.writerKey)
    const keyPair = await ctx.database.store.createKeyPair('cero/call/' + ctx.id)
    const key = hid.encode(keyPair.publicKey)
    let seats = await this._seats(ctx, device)
    const alone = seats.mine && !seats.live.length
    if (alone) seats = await call(ctx.callLeave).then(() => this._seats(ctx, device))
    const { rows, live, mine } = seats
    const rides = off.length > 0 && (await supports(ctx.callStart, 'off'))
    const dark = rides ? { off } : {}
    if (!live.length) await call(ctx.callStart, { to, over: rows[0]?.call ?? null, key, ...dark })
    else await call(ctx.callJoin, { call: live[0].call, to, key, ...dark })
    if (!rides) for (const lane of off) await call(ctx.callLane, { lane, on: false })
    if (mine?.screen) await call(ctx.callLane, { lane: 'screen', on: false })
    const held = await open(this.me[ctx.type], { id: ctx.id })
    return new Line(this, held, device, stream, keyPair)
  }

  async _seats(ctx, device) {
    const { data: rows } = await get(ctx.participants)
    const now = this.now()
    const live = rows.filter((row) => row.id !== device && !ghost(row, now))
    return { rows, live, mine: rows.find((row) => row.id === device) }
  }

  _queue(fn) {
    const heard = (err) => err.code === 'CLOSED' || this._closed || this.me.onerror(err)
    this._rings = inTurn(this._rings, fn).catch(heard)
  }

  async _ring(ctx) {
    const { rings } = this.me.local
    const now = this.now()
    const rang = await this._rang(ctx)
    const key = rang && `${rang.call}/${rang.at}`
    if (rang && this._seen.get(ctx.id)?.key !== key) {
      const fresh = now - rang.at < CALL_DURATIONS.fresh
      this._seen.set(ctx.id, { key, until: fresh ? now + CALL_DURATIONS.ring : 0 })
    }
    const until = rang ? this._seen.get(ctx.id).until : 0
    const { data: was } = await get(rings, ctx.id)
    if (until <= now) return was && del(rings, ctx.id)
    const name = (await get(this.me.handles, ctx.id)).data?.name ?? null
    const ring = { id: ctx.id, type: ctx.type, name, by: rang.by, at: rang.at, until }
    if (was && Object.keys(ring).every((field) => was[field] === ring[field])) return
    await put(rings, ring)
    this._expire()
  }

  async _rang(ctx) {
    const you = this.me.identity.id
    const { data: rows } = await get(ctx.participants)
    const { data: going } = rows.length ? await get(ctx.calls, rows[0].call) : { data: null }
    const rang = going?.rung?.[you]
    const on = (member) => rows.some((row) => row.member === member)
    if (!rang || you in (going.denied ?? {}) || on(you) || !on(rang.by)) return null
    return { ...rang, call: going.id }
  }

  _expire() {
    this._queue(async () => {
      clearTimeout(this._timer)
      const { rings } = this.me.local
      const now = this.now()
      const { data } = await get(rings)
      for (const ring of data.filter((ring) => ring.until <= now)) await del(rings, ring.id)
      const next = Math.min(...data.map((ring) => ring.until).filter((until) => until > now))
      const due = next !== Infinity && !this._closed
      if (due) this._timer = setTimeout(() => this._expire(), next - now)
    })
  }
}

function ids(to) {
  if (to == null) return null
  const listed = Array.isArray(to) && to.every((id) => typeof id === 'string')
  if (!listed) throw CeroError.INVALID('to takes member ids')
  return to
}

function within(promises, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    Promise.allSettled(promises).then(() => resolve(clearTimeout(timer)))
  })
}

export { Calls, ids }
