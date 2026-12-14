import hid from 'hypercore-id-encoding'
import { CeroError } from '@cero-base/core/errors'
import { can, WRITE } from '@cero-base/core/utils'
import { t } from '../lib/spec.js'
import { hook } from '../operators/hooks.js'
import { del, get, put, set } from '../operators/crud.js'
import { STATUS, CALL_LANES, CALL_FLAGS, CALL_DURATIONS } from '../lib/constants.js'
import { Calls, ids } from '../calls/index.js'

const SCHEMA = {
  calls: t.collection(
    {
      status: t.uint,
      rung: t.json,
      denied: t.json,
      endedAt: t.int,
      endedBy: t.string
    },
    { indexes: { status: ['status', 'index'] } }
  ),
  participants: t.collection({
    callId: t.string,
    memberId: t.string,
    audio: t.bool,
    video: t.bool,
    seenAt: t.int,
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
  rungBy: t.string,
  rungAt: t.int,
  expiresAt: t.int
})

const lines = t.collection({ type: t.string, name: t.string })

/**
 * Calls in the app's handles: who is on one, ringing the members it names, the media between them,
 * and the verbs `dial`, `end`, `leave`, `mute`, `share` and `decline`. Every handle type has them, or the `types` named.
 * The rows change only through the actions it declares, under rules every device runs at apply.
 *
 * @param {{ types?: string[] }} [opts]
 * @returns {import('./index.js').Extension}
 */
function calls({ types } = {}) {
  return {
    name: 'calls',
    schema(names) {
      const unknown = types?.find((type) => !names.includes(type))
      if (unknown) throw CeroError.INVALID('calls: no type ' + unknown)
      const typed = Object.fromEntries((types ?? names).map((type) => [type, SCHEMA]))
      return { ...typed, local: { rings, lines } }
    },
    setup(me) {
      const { handles = {} } = me.device.spec
      const typed = Object.keys(handles).filter((type) => handles[type].meta.refs.callStart)
      for (const type of typed) rules(me[type])
      me.device.calls = new Calls(me, typed)
      return me.device.calls
    },
    open: (ctx) => ctx.entry.me.device.calls.follow(ctx)
  }
}

function rules(type) {
  const refuse = () => {
    throw CeroError.INVALID('a call is written by its verbs')
  }
  for (const ref of [type.calls, type.participants]) hook(ref, { before: refuse })
  for (const ref of [type.members, type.devices]) hook(ref, { before: gone })
  const actions = { start, join, leave, end, deny, beat, lane }
  for (const [name, rule] of Object.entries(actions)) {
    hook(type['call' + name[0].toUpperCase() + name.slice(1)], { after: rule })
  }
}

async function start(op, ctx) {
  const { row, memberId, device, ts } = op
  const to = ids(row.to)
  keyed(row.key)
  const { data: rows } = await get(ctx.participants)
  let going = rows[0]?.callId ?? null
  const stale = (seat) => ts - seat.seenAt >= CALL_DURATIONS.ghost
  if (going && row.over === going && rows.every(stale)) {
    for (const seat of rows) await del(ctx.participants, seat.id)
    const ended = Math.max(...rows.map((seat) => seat.seenAt))
    await finish(ctx, going, ended, null)
    going = null
  }
  if (going) return enter(op, ctx, going, to)
  const writers = async () => (await get(ctx.members)).data.filter((m) => can(m.role, WRITE))
  const rung = ringing({}, to ?? (await writers()).map((m) => m.id), memberId, ts)
  const fresh = { status: STATUS.RINGING, rung, denied: {}, endedAt: 0, endedBy: null }
  const { data: started } = await put(ctx.calls, fresh)
  await put(ctx.participants, seat(device, started.id, memberId, ts, row.key, down(row.off)))
}

async function join(op, ctx) {
  const to = ids(op.row.to)
  keyed(op.row.key)
  const { id } = await meant(ctx, op.row.call)
  if (!id) throw CeroError.INVALID('the call ended')
  await enter(op, ctx, id, to)
}

async function meant(ctx, named) {
  const { data: rows } = await get(ctx.participants)
  const id = rows[0]?.callId
  if (!id || (id !== named && (await get(ctx.calls, named)).data)) return { rows }
  return { id, rows }
}

async function enter({ row, memberId, device, ts }, ctx, id, to) {
  const { data: going } = await get(ctx.calls, id)
  const { data: mine } = await get(ctx.participants, device)
  const denied = { ...going.denied }
  for (const member of to ?? []) delete denied[member]
  const rung = ringing(going.rung, to ?? [], memberId, ts)
  const first = going.status === STATUS.RINGING && memberId !== going.createdBy
  if (first || to?.length) {
    await set(ctx.calls, { id, rung, denied, status: first ? STATUS.ANSWERED : going.status })
  }
  const off = down(row.off)
  const dark = Object.fromEntries(off.map((lane) => [lane, false]))
  if (mine?.callId === id) await set(ctx.participants, { id: device, seenAt: ts, ...dark })
  else await put(ctx.participants, seat(device, id, memberId, ts, row.key, off))
}

function down(off) {
  if (off == null) return []
  const lanes = Array.isArray(off) && off.every((lane) => CALL_LANES.includes(lane))
  if (!lanes) throw CeroError.INVALID('off takes ' + CALL_LANES.join(' or '))
  return off
}

async function finish(ctx, id, endedAt, endedBy) {
  const { data } = await get(ctx.calls, id)
  const status = data.status === STATUS.RINGING ? STATUS.MISSED : STATUS.ENDED
  await set(ctx.calls, { id, status, endedAt, endedBy })
}

async function leave({ memberId, device, ts }, ctx) {
  const { data: rows } = await get(ctx.participants)
  const mine = rows.find((row) => row.id === device)
  if (!mine) return
  await del(ctx.participants, device)
  if (rows.length === 1) await finish(ctx, mine.callId, ts, memberId)
}

async function end({ row, memberId, device, ts }, ctx) {
  const { data: rows } = await get(ctx.participants)
  const mine = rows.find((seat) => seat.id === device)
  if (!mine && rows[0]?.callId === row.call) throw CeroError.INVALID('ended by a device not on it')
  if (!mine) return
  for (const seat of rows) await del(ctx.participants, seat.id)
  await finish(ctx, mine.callId, ts, memberId)
}

async function deny({ row, memberId, ts }, ctx) {
  const { id, rows } = await meant(ctx, row.call)
  if (!id) return
  const { data: going } = await get(ctx.calls, id)
  if (!going.rung?.[memberId] && id !== row.call) return
  if (!going.rung?.[memberId]) throw CeroError.INVALID('the call does not ring them')
  const denied = { ...going.denied, [memberId]: row.reason ?? '' }
  const over =
    going.status === STATUS.RINGING && Object.keys(going.rung).every((member) => member in denied)
  if (over) for (const seat of rows) await del(ctx.participants, seat.id)
  await set(ctx.calls, {
    id,
    denied,
    ...(over && { status: STATUS.MISSED, endedAt: ts, endedBy: memberId })
  })
}

async function beat({ device, ts }, ctx) {
  const { data: mine } = await get(ctx.participants, device)
  if (mine) await set(ctx.participants, { id: device, seenAt: ts })
}

async function lane({ row, device, ts }, ctx) {
  if (!CALL_FLAGS.includes(row.lane)) throw CeroError.INVALID('a lane is ' + CALL_FLAGS.join(', '))
  const { data: mine } = await get(ctx.participants, device)
  if (mine) await set(ctx.participants, { id: device, [row.lane]: row.on, seenAt: ts })
}

async function gone({ op, name, id, row, memberId, ts }, ctx) {
  const out = op === 'del' || (name === 'members' && op === 'set' && !can(row.role, WRITE))
  if (!out) return
  const { data: rows } = await get(ctx.participants)
  const off = rows.filter((seat) => seat.memberId === id || seat.id === id)
  for (const seat of off) await del(ctx.participants, seat.id)
  const emptied = off.length && off.length === rows.length
  if (emptied) await finish(ctx, rows[0].callId, ts, memberId)
}

function keyed(key) {
  try {
    if (key) hid.decode(key)
  } catch {
    throw CeroError.INVALID('a call key is a 32-byte key')
  }
}

function ringing(rung, members, by, at) {
  const out = { ...rung }
  for (const member of members) if (member !== by) out[member] = { by, at }
  return out
}

function seat(device, callId, memberId, seenAt, key, off) {
  const on = { audio: !off.includes('audio'), video: !off.includes('video'), screen: false }
  return { id: device, callId, memberId, ...on, seenAt, key: key || null }
}

export { calls }
