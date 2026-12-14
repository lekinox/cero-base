import hid from 'hypercore-id-encoding'
import { CeroError } from '@cero-base/core/errors'
import { inTurn } from '@cero-base/core/utils'
import { Line } from './line.js'
import { muted } from './lanes.js'
import { call, del, get, put } from '../operators/crud.js'
import { open, close } from '../operators/context.js'
import { STATUS, CALL_DURATIONS } from '../lib/constants.js'
import { within } from '../lib/wait.js'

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
    const step = () => this._queue(() => this._mark(ctx))
    const off = ctx.database.onUpdate('participants', step)
    step()
    return () => {
      off()
      return this._hangup(ctx.id)
    }
  }

  async dial(ctx, { to = null, stream = null, off = muted(stream) } = {}) {
    if (!this.types.has(ctx.type)) throw CeroError.INVALID('no calls in this context')
    for (const id of ids(to) ?? []) {
      const { data } = await get(ctx.members, id)
      if (data?.status !== STATUS.IN) throw CeroError.UNKNOWN('member', id)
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
    if (rows.length) await call(ctx.callDeny, { call: rows[0].callId, reason })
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
    const held = left.filter(Boolean).map((line) => line.waitHeld())
    if (held.length) await within(Promise.allSettled(held), CALL_DURATIONS.quit).catch(() => {})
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
    const { data: rows } = await get(ctx.participants)
    await this._ring(ctx, rows)
    const device = hid.encode(ctx.database.writerKey)
    const { data: was } = await get(local.lines, ctx.id)
    if (!rows.some((seat) => seat.id === device)) {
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
    let seats = await this.seats(ctx, device)
    const alone = seats.mine && !seats.live.length
    if (alone) seats = await call(ctx.callLeave).then(() => this.seats(ctx, device))
    const { rows, live, mine } = seats
    if (!live.length) await call(ctx.callStart, { to, over: rows[0]?.callId ?? null, key, off })
    else await call(ctx.callJoin, { call: live[0].callId, to, key, off })
    if (mine?.screen) await call(ctx.callLane, { lane: 'screen', on: false })
    const held = await open(this.me[ctx.type], { id: ctx.id })
    return new Line(this, held, device, stream, keyPair)
  }

  async seats(ctx, device) {
    const { data: rows } = await get(ctx.participants)
    const fresh = this.now() - CALL_DURATIONS.ghost
    const live = rows.filter((row) => row.id !== device && row.seenAt > fresh)
    return { rows, live, mine: rows.find((row) => row.id === device) }
  }

  _queue(fn) {
    const heard = (err) => err.code === 'CLOSED' || this._closed || this.me.onerror(err)
    this._rings = inTurn(this._rings, fn).catch(heard)
  }

  async _ring(ctx, rows) {
    const { rings } = this.me.local
    const now = this.now()
    const rang = await this._rang(ctx, rows)
    const key = rang && `${rang.call}/${rang.at}`
    if (rang && this._seen.get(ctx.id)?.key !== key) {
      const fresh = now - rang.at < CALL_DURATIONS.fresh
      this._seen.set(ctx.id, { key, until: fresh ? now + CALL_DURATIONS.ring : 0 })
    }
    const until = rang ? this._seen.get(ctx.id).until : 0
    const { data: was } = await get(rings, ctx.id)
    if (until <= now) return was && del(rings, ctx.id)
    const name = (await get(this.me.handles, ctx.id)).data?.name ?? null
    const { id, type } = ctx
    const ring = { id, type, name, rungBy: rang.by, rungAt: rang.at, expiresAt: until }
    if (was && Object.keys(ring).every((field) => was[field] === ring[field])) return
    await put(rings, ring)
    this._expire()
  }

  async _rang(ctx, rows) {
    const you = this.me.identity.id
    const on = (member) => rows.some((row) => row.memberId === member)
    if (!rows.length || on(you)) return null
    const { data: going } = await get(ctx.calls, rows[0].callId)
    const rang = going?.rung?.[you]
    if (!rang || you in (going.denied ?? {}) || !on(rang.by)) return null
    return { ...rang, call: going.id }
  }

  _expire() {
    this._queue(async () => {
      clearTimeout(this._timer)
      const { rings } = this.me.local
      const now = this.now()
      const { data } = await get(rings)
      for (const ring of data.filter((ring) => ring.expiresAt <= now)) await del(rings, ring.id)
      const next = Math.min(...data.map((ring) => ring.expiresAt).filter((until) => until > now))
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

export { Calls, ids }
