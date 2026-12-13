import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import crypto from 'hypercore-crypto'
import { Invite, CeroError } from '@cero-base/core'
import { Pass } from '@cero-base/core/pairing'
import { can, grants, isRank, INVITE, WRITE } from '@cero-base/core/utils'
import { PASSES } from './constants.js'
import { Tasks } from './tasks.js'
import { get } from '../operators/crud.js'

const ADD = 'add-pass'

export async function inviteFrom(ctx, { from, ...opts }) {
  const { me } = ctx.entry
  const { to } = opts
  if (to == null) throw CeroError.INVALID("'from' needs a 'to'")
  if (opts.data != null) throw CeroError.INVALID("'from' carries no data")
  if (typeof from === 'string') return inviteById(ctx, from, opts)
  if (!from?.members || from === me) throw CeroError.INVALID("'from' is a shared context")
  const { data: you } = await get(from.members, me.identity.id)
  if (!can(you?.role, WRITE)) throw CeroError.DENIED(null, 'you cannot write in from')
  const seats = (await from.database.get(from.devices.name)).data
  const devices = seats.filter((seat) => seat.memberId === to && seat.key)
  if (!devices.length) throw CeroError.UNKNOWN('member', to)
  if (await invited(ctx, from.database, opts)) return null
  if (!(await supports(from.database, ADD))) throw CeroError.UNSUPPORTED(ADD)
  const { key, encryptionKey, keyring } = ctx.database
  const fields = { key, encryptionKey, epochs: keyring.all(), data: b4a.from(ctx.type) }
  if (!Pass.fits(devices, fields)) throw CeroError.INVALID('too many keys to seal')
  const invite = await ctx.pair.invite({ ...opts, keys: devices.map((seat) => seat.key) })
  await ctx.database.rotation.waitSettled()
  const { data: live } = await get(ctx.invites, b4a.toHex(Invite.parse(invite).id))
  if (!live) return invite
  const pass = Pass.seal(devices, { ...fields, epochs: keyring.all(), invite })
  const id = passId(from.database, live)
  await deliver(from, { id, to, pass, createdAt: Date.now() })
  return invite
}

async function inviteById(ctx, id, opts) {
  const { me } = ctx.entry
  const { data: listed } = await get(me.handles, id)
  if (!listed) throw CeroError.UNKNOWN('handle', id)
  const from = await me.shared.hold(listed.type, { id })
  try {
    return await inviteFrom(ctx, { ...opts, from })
  } finally {
    await from.close()
  }
}

export async function promised(ctx, id) {
  const { data: member } = await get(ctx.members, id)
  if (member) return member
  const identity = hid.decode(id)
  const { data: requests } = await get(ctx.requests)
  return requests.find((row) => row.promised && b4a.equals(row.identity, identity))
}

// A retry can verify delivery in this source without publishing the destination's invite id.
function passId(db, invite) {
  return b4a.toHex(crypto.hash([db.key, b4a.from(invite.id, 'hex')]).subarray(0, 16))
}

function sent(db, id) {
  const table = `@${db.ns}/${PASSES}`
  return db.view.get(table, { id })
}

const deliver = Tasks.define(async function deliver({ database }, row) {
  if (!(await sent(database, row.id))) await database.call(ADD, row)
})

async function invited(ctx, db, { to, role = 'member', confirm, reuse }) {
  if (confirm || reuse || !isRank(role)) throw CeroError.INVALID('directed invite options')
  const { data: own } = await get(ctx.members, ctx.entry.me.identity.id)
  if (!can(own?.role, INVITE) || !grants(own.role, role)) throw CeroError.DENIED(null, 'invite')
  const member = await promised(ctx, to)
  const pending =
    member ??
    (await get(ctx.invites, { to })).data.find(
      (row) => !row.expiresAt || row.expiresAt > Date.now()
    )
  if (!pending) return false
  if (pending.role !== role) throw CeroError.INVALID('different role')
  if (member) return true
  const pass = await sent(db, passId(db, pending))
  if (pass?.to !== to) throw CeroError.INVALID('invite delivery unconfirmed')
  return true
}

export async function supports(database, action) {
  const at = Math.min(database.version, await database.dispatcher.version(database.view))
  return (database.meta.since?.routes[`@${database.ns}/${action}`] ?? 0) <= at
}
