import c from 'compact-encoding'
import hid from 'hypercore-id-encoding'
import Hypercore from 'hypercore'
import { Identity, Invite, Pairing, CeroError } from '@cero-base/core'
import { epochEntries } from '@cero-base/core/database/encryption'
import { Device } from '../lib/device.js'
import { ME, JOIN_ENDS } from '../lib/constants.js'
import { Tasks } from '../lib/tasks.js'
import { get, put, set, del } from './crud.js'
import { keepAsk, settle } from './asks.js'

const flights = new WeakMap()

const ENDED = {
  denied: ({ reason }) => CeroError.DENIED(reason),
  expired: () => CeroError.EXPIRED(),
  cancelled: () => CeroError.CANCELLED(),
  removed: () => CeroError.DENIED('removed')
}

export const join = Tasks.tasked(function join(ctx, invite, type, ...rest) {
  const signal = rest.pop()
  const [pass] = rest
  const id = type === ME ? ME : hid.encode(Invite.parse(invite).key)
  const mine = flights.get(ctx) ?? flights.set(ctx, new Map()).get(ctx)
  const asked = { id, type, invite, pass }
  const enter = () => entering(ctx, asked, signal).finally(() => mine.delete(id))
  return mine.get(id) ?? mine.set(id, enter()).get(id)
})

export async function resumeJoins(me) {
  for (const state of ['asking', 'joining']) {
    for (const { id, type, invite, encryptionKey } of (await get(me.handles, { state })).data) {
      const mine = encryptionKey || (await get(me.local.joins, id)).data
      if (mine && !flights.get(me)?.has(id)) await join.start(me, invite, type)
    }
  }
  await settle(me)
}

async function entering(ctx, asked, signal) {
  if (asked.type === ME) return linking(ctx, asked, signal)
  if (await settled(ctx, asked)) return asked.id
  let { data: row } = await get(ctx.local.joins, asked.id)
  if (row && row.invite !== asked.invite) row = null
  const keyed = !row && (await get(ctx.handles, asked.id)).data?.state === 'joining'
  if (!row && !keyed) row = await prepare(ctx, asked)
  if (row && !row.key) {
    await listAsk(ctx, row)
    row = asked.pass ? await take(ctx, row, asked.pass) : await ask(ctx, row, signal)
  }
  if (row) await listKeys(ctx, row)
  await claim(ctx, row ?? asked, signal)
  return asked.id
}

async function linking(ctx, asked, signal) {
  let { data: row } = await get(ctx.local.joins, asked.id)
  if (!row) row = await prepare(ctx, asked)
  const { invite } = asked
  if (!row.key && row.invite !== invite) row = (await put(ctx.local.joins, { ...row, invite })).data
  if (!row.key) await ask(ctx, row, signal)
  return asked.id
}

async function settled(ctx, { id, invite }) {
  const { data: listed } = await get(ctx.handles, id)
  const state = listed?.invite === invite ? listed.state : null
  if (state !== 'in' && !ENDED[state]) return false
  await del(ctx.local.joins, id)
  if (ENDED[state]) throw ENDED[state](listed)
  return true
}

async function take(ctx, row, { key, encryptionKey, epochs }) {
  const { mailbox, spec } = ctx.device
  const writer = Device.keyPair(row.secretKey)
  const identity = ctx.identity
  await Pairing.write(mailbox, row.invite, { identity, spec: spec.handles[row.type], writer })
  const keys = { key, encryptionKey, epochs: c.encode(epochEntries, epochs) }
  return (await put(ctx.local.joins, { ...row, ...keys })).data
}

async function prepare(ctx, row) {
  if (row.type === ME) {
    const { data } = Invite.parse(row.invite)
    if (data?.byteLength !== 32) throw CeroError.INVALID_INVITE('not a device invite')
    if ((await get(ctx.local.device)).data) throw CeroError.INVALID('set up already')
    row.device = Identity.randomKeyPair().secretKey
  }
  return (await put(ctx.local.joins, { ...Identity.randomKeyPair(), ...row })).data
}

async function listAsk(ctx, row) {
  const { id, type, invite } = row
  const writer = hid.encode(row.publicKey)
  const { data: listed } = await get(ctx.handles, id)
  const { key } = Invite.parse(invite)
  const stands = listed?.state === 'asking' && listed.writer === writer
  if (!stands) await put(ctx.handles, { id, type, invite, key, state: 'asking', writer })
  await keepAsk(ctx, row)
}

async function ask(ctx, row, signal) {
  const { mailbox, options } = ctx.device
  const writer = Device.keyPair(row.secretKey)
  const mine = row.type === ME
  if (mine) options.onpairing?.(requestOf(mailbox.network.store, writer.publicKey))
  let kept = null
  const keep = async (answer) => {
    if (answer instanceof Error) {
      if (!mine) await over(ctx, row, JOIN_ENDS[answer.code], answer.reason)
      return
    }
    const { key, encryptionKey, proof } = answer
    const epochs = c.encode(epochEntries, answer.epochs)
    kept = (await put(ctx.local.joins, { ...row, key, encryptionKey, epochs, proof })).data
  }
  const device = mine && Device.keyPair(row.device)
  const identity = mine ? new Identity({ device, bare: true }) : ctx.identity
  await identity.ready()
  const spec = mine ? ctx.device.spec : ctx.device.spec.handles[row.type]
  const timeout = mine ? (options.replyTimeout ?? options.pairingTimeout) : 0
  try {
    await Pairing.join(mailbox, row.invite, { identity, spec, writer, keep, signal, timeout })
  } catch (err) {
    const state = signal?.aborted ? 'cancelled' : JOIN_ENDS[err.code]
    if (!state) throw ctx.closing ? CeroError.CLOSED('join') : err
    if (mine) await del(ctx.local.joins, row.id)
    else await over(ctx, row, state, err.reason)
    throw err
  }
  return kept
}

async function over(ctx, row, state, reason = null) {
  const { data: listed } = await get(ctx.handles, row.id)
  const writer = row.publicKey && hid.encode(row.publicKey)
  const asked = listed?.state === 'asking' && listed.writer === writer
  const turned = listed?.state === 'joining' && state === 'denied'
  const ends = state && listed?.invite === row.invite && (asked || turned)
  const end = { id: row.id, state, reason, encryptionKey: null, epochs: null }
  try {
    if (ends) await set(ctx.handles, end)
  } catch (err) {
    if (err.code !== 'REFUSED') throw err
  }
  await del(ctx.local.joins, row.id)
}

function requestOf(store, publicKey) {
  return hid.encode(Hypercore.key({ version: store.manifestVersion, signers: [{ publicKey }] }))
}

async function listKeys(ctx, row) {
  const { id, type, key, invite, encryptionKey, epochs, publicKey, secretKey } = row
  await ctx.shared.shut(id)
  await put(ctx.local['handle-keypairs'], { id, publicKey, secretKey })
  const listed = (await get(ctx.handles, id)).data?.state
  const keys = { id, type, key, invite, encryptionKey, epochs }
  if (listed !== 'in') await set(ctx.handles, { ...keys, state: 'joining' })
}

async function claim(ctx, row, signal) {
  const { id, type } = row
  const stop = () => ctx.shared.shut(id).catch(ctx.onerror)
  signal?.addEventListener('abort', stop)
  let joined = null
  try {
    joined = await ctx.shared.hold(type, { id })
    if (joined.database.writable) await joined.database.bootstrap({ recovering: true })
    const listed = (await get(ctx.handles, id)).data?.state
    if (listed === 'joining') await set(ctx.handles, { id, state: 'in' })
    await del(ctx.local.joins, id)
    if (row.publicKey) await del(ctx.local.asks, hid.encode(row.publicKey))
  } catch (err) {
    await joined?.close({ all: true })
    if (err.code === 'DENIED') await over(ctx, row, 'denied', err.reason)
    if (signal?.aborted) await del(ctx.local.joins, id)
    throw err
  } finally {
    signal?.removeEventListener('abort', stop)
  }
  ctx.shared.arrive(joined)
  await joined.close()
}
