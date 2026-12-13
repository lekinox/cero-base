import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import { Invite, Pairing } from '@cero-base/core'
import { STATUS, HANDLE_ENDED, ENDED_KEPT } from '../lib/constants.js'
import { get, put, set, del } from './crud.js'
import { transact } from './transact.js'

const UNSETTLED = [STATUS.ASKING, STATUS.JOINING]

const taking = new WeakMap()

export async function keepAsk(me, { id: handle, type, invite, publicKey, secretKey }) {
  const id = hid.encode(publicKey)
  if ((await get(me.local.asks, id)).data) return
  const ask = { id, handle, type, invite, publicKey, secretKey, createdAt: Date.now() }
  await put(me.local.asks, ask)
}

export async function cancelAsk(me, invite) {
  return giveUp(me, hid.encode(Invite.parse(invite).key))
}

async function giveUp(me, id) {
  const { data: listed } = await get(me.handles, id)
  if (!UNSETTLED.includes(listed?.status)) return false
  try {
    await set(me.handles, {
      id,
      status: STATUS.CANCELLED,
      reason: null,
      encryptionKey: null,
      epochs: null
    })
  } catch (err) {
    if (err.code === 'REFUSED') return false
    throw err
  }
  const { tasks } = me.device
  const same = ([asked]) => hid.encode(Invite.parse(asked).key) === id
  await tasks.cancel(tasks.operations.join, same)
  return true
}

export async function settle(me) {
  for (const ask of (await get(me.local.asks)).data) await check(me, ask)
}

async function check(me, ask) {
  const { data: listed } = await get(me.handles, ask.handle)
  const status = listed?.status
  if (UNSETTLED.includes(status) && listed.writer === ask.id) return
  const own = listed && status !== STATUS.CANCELLED && (!listed.writer || listed.writer === ask.id)
  if (own && listed.invite === ask.invite) return del(me.local.asks, ask.id)
  const { tasks } = me.device
  const { data: joining } = await get(me.local.joins, ask.handle)
  const mine = joining && hid.encode(joining.publicKey) === ask.id
  if (mine) await tasks.cancel(tasks.operations.join, ([invite]) => invite === joining.invite)
  const going = taking.get(me) ?? taking.set(me, new Set()).get(me)
  if (going.has(ask.id)) return
  going.add(ask.id)
  const quiet = (err) => !me.closing && me.onerror(err)
  takeBack(me, ask)
    .catch(quiet)
    .finally(() => going.delete(ask.id))
}

async function takeBack(me, ask) {
  if (ask.createdAt >= Date.now() - ENDED_KEPT) await announce(me, ask)
  await del(me.local.asks, ask.id)
  const { data: listed } = await get(me.handles, ask.handle)
  if (listed?.status !== STATUS.CANCELLED || listed.writer !== ask.id) return
  if (listed.updatedAt < me.device.launched) return del(me.handles, ask.handle)
  const { handle: id, publicKey, secretKey, invite } = ask
  await put(me.local['handle-keypairs'], { id, publicKey, secretKey, invite })
}

function announce(me, { type, invite, publicKey, secretKey }) {
  const spec = me.device.spec.handles[type]
  return Pairing.cancel(me.device.mailbox, invite, { spec, writer: { publicKey, secretKey } })
}

export async function sweep(me) {
  const old = Date.now() - ENDED_KEPT
  const quiet = (err) => !me.closing && me.onerror(err)
  const ended = []
  for (const status of HANDLE_ENDED) ended.push(...(await get(me.handles, { status })).data)
  const gone = ended.filter((row) => row.updatedAt < old).map((row) => row.id)
  for (const status of UNSETTLED) {
    const waiting = (await get(me.handles, { status })).data
    for (const row of waiting.filter((row) => row.updatedAt < old)) await giveUp(me, row.id)
  }
  for (const row of ended) {
    if (row.status === STATUS.CANCELLED && row.updatedAt >= old) retract(me, row).catch(quiet)
  }
  if (!gone.length) return
  const drop = async (batch) => {
    for (const id of gone) await del(batch.handles, id)
  }
  await transact(me, drop)
  for (const id of gone) await del(me.local['handle-keypairs'], id)
}

async function retract(me, { id, type }) {
  const { data: kept } = await get(me.local['handle-keypairs'], id)
  if (!kept?.invite) return
  await announce(me, { ...kept, type })
  const { data: now } = await get(me.local['handle-keypairs'], id)
  if (now?.invite !== kept.invite || !b4a.equals(now.publicKey, kept.publicKey)) return
  await del(me.local['handle-keypairs'], id)
  const { data: listed } = await get(me.handles, id)
  const ended = listed?.status === STATUS.CANCELLED && listed.writer === hid.encode(kept.publicKey)
  if (ended) await del(me.handles, id)
}
