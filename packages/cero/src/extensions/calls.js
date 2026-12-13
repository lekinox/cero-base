import hid from 'hypercore-id-encoding'
import { CeroError } from '@cero-base/core/errors'
import { can, WRITE } from '@cero-base/core/utils'
import { t } from '../lib/spec.js'
import { hook } from '../operators/hooks.js'
import { del, get, put, set } from '../operators/crud.js'
import { STATUS, CALL_LANES, CALL_FLAGS, CALL_DURATIONS } from '../lib/constants.js'
import { Calls, ids } from '../calls/index.js'

const SCHEMA = {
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

// Public names are independent of the fields shipped by the first calls extension.
SCHEMA.calls.view = 'call'
SCHEMA.participants.view = 'participant'
rings.view = 'ring'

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
  hook(type.calls, { before: refuse })
  hook(type.participants, { before: refuse })
  hook(type.members, { before: gone })
  hook(type.devices, { before: gone })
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
  if (
    going &&
    row.over === going &&
    rows.every((seat) => ts - seat.lastSeenAt >= CALL_DURATIONS.ghost)
  ) {
    for (const seat of rows) await del(ctx.participants, seat.id)
    const ended = Math.max(...rows.map((seat) => seat.lastSeenAt))
    await set(ctx.calls, { id: going, ended, endedBy: null })
    going = null
  }
  if (going) return enter(op, ctx, going, to)
  const writers = async () => (await get(ctx.members)).data.filter((m) => can(m.role, WRITE))
  const rung = ringing({}, to ?? (await writers()).map((m) => m.id), memberId, ts)
  const fresh = { by: memberId, rung, denied: {}, ended: 0, endedBy: null, answered: false }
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
    await set(ctx.calls, { id, rung, denied, answered: first || going.status === STATUS.ANSWERED })
  }
  const off = down(row.off)
  const dark = Object.fromEntries(off.map((lane) => [lane, false]))
  if (mine?.callId === id) await set(ctx.participants, { id: device, at: ts, ...dark })
  else await put(ctx.participants, seat(device, id, memberId, ts, row.key, off))
}

function down(off) {
  if (off == null) return []
  const lanes = Array.isArray(off) && off.every((lane) => CALL_LANES.includes(lane))
  if (!lanes) throw CeroError.INVALID('off takes ' + CALL_LANES.join(' or '))
  return off
}

async function leave({ memberId, device, ts }, ctx) {
  const { data: rows } = await get(ctx.participants)
  const mine = rows.find((row) => row.id === device)
  if (!mine) return
  await del(ctx.participants, device)
  if (rows.length === 1) await set(ctx.calls, { id: mine.callId, ended: ts, endedBy: memberId })
}

async function end({ row, memberId, device, ts }, ctx) {
  const { data: rows } = await get(ctx.participants)
  const mine = rows.find((seat) => seat.id === device)
  if (!mine && rows[0]?.callId === row.call) throw CeroError.INVALID('ended by a device not on it')
  if (!mine) return
  for (const seat of rows) await del(ctx.participants, seat.id)
  await set(ctx.calls, { id: mine.callId, ended: ts, endedBy: memberId })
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
  await set(ctx.calls, { id, denied, ...(over && { ended: ts, endedBy: memberId }) })
}

async function beat({ device, ts }, ctx) {
  const { data: mine } = await get(ctx.participants, device)
  if (mine) await set(ctx.participants, { id: device, at: ts })
}

async function lane({ row, device, ts }, ctx) {
  if (!CALL_FLAGS.includes(row.lane)) throw CeroError.INVALID('a lane is ' + CALL_FLAGS.join(', '))
  const { data: mine } = await get(ctx.participants, device)
  if (mine) await set(ctx.participants, { id: device, [row.lane]: row.on, at: ts })
}

async function gone({ op, name, id, row, memberId, ts }, ctx) {
  const out = op === 'del' || (name === 'members' && op === 'set' && !can(row.role, WRITE))
  if (!out) return
  const { data: rows } = await get(ctx.participants)
  const off = rows.filter((seat) => seat.memberId === id || seat.id === id)
  for (const seat of off) await del(ctx.participants, seat.id)
  const emptied = off.length && off.length === rows.length
  if (emptied) await set(ctx.calls, { id: rows[0].callId, ended: ts, endedBy: memberId })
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

function seat(device, call, member, ts, key, off) {
  const on = { audio: !off.includes('audio'), video: !off.includes('video'), screen: false }
  return { id: device, call, member, ...on, at: ts, key: key || null }
}

export { calls }
