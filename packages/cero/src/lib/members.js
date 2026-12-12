import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import AbortController from 'bare-abort-controller'
import { Identity, Invite, Pairing, CeroError } from '@cero-base/core'
import { Pass } from '@cero-base/core/pairing'
import { can, WRITE } from '@cero-base/core/utils'
import { PASSES, PASS_LOOKS, SPENT } from './constants.js'
import { touched } from './changes.js'
import { until } from './wait.js'
import { get, put, del } from '../operators/crud.js'
import { join } from '../operators/join.js'

const ADD = 'add-pass'
const DEL = 'del-pass'

class Members extends Pairing {
  constructor(ctx, opts) {
    super(opts)
    this.context = ctx
    this._looks = new Map()
    this._watching = new Set()
    this._turn = 0
    const { serving } = ctx.entry.me.local
    let listed = null
    this._listing = Promise.resolve()
    this.on('serving', (on) => {
      if (on === listed) return
      listed = on
      const list = () => (on ? put(serving, { id: ctx.id, type: ctx.type }) : del(serving, ctx.id))
      this._listing = this._listing.then(list).catch((err) => ctx.closing || ctx.onerror(err))
    })
  }

  async invite(opts) {
    const invite = await (opts?.from != null ? this._inviteFrom(opts) : super.invite(opts))
    await this._listing
    return invite
  }

  async _inviteFrom({ from, ...opts }) {
    const ctx = this.context
    const { me } = ctx.entry
    const { to } = opts
    if (to == null) throw CeroError.INVALID("'from' needs a 'to'")
    if (opts.data != null) throw CeroError.INVALID("'from' carries no data")
    if (typeof from === 'string') return this._inviteById(from, opts)
    if (!from?.members || from === me) throw CeroError.INVALID("'from' is a shared context")
    const { data: you } = await get(from.members, me.identity.id)
    if (!can(you?.role, WRITE)) throw CeroError.DENIED(null, 'you cannot write in from')
    const seats = (await from.database.get(from.devices.name)).data
    const devices = seats.filter((seat) => seat.memberId === to && seat.key)
    if (!devices.length) throw CeroError.UNKNOWN('member', to)
    await checkFree(ctx, to)
    if (!(await supports(from.database, ADD))) throw CeroError.UNSUPPORTED(ADD)
    const { key, encryptionKey, keyring } = ctx.database
    const fields = { key, encryptionKey, epochs: keyring.all(), data: b4a.from(ctx.type) }
    if (!Pass.fits(devices, fields)) throw CeroError.INVALID('too many keys to seal')
    const invite = await this.invite({ ...opts, keys: devices.map((seat) => seat.key) })
    await ctx.database.rotation.settled()
    const { data: live } = await get(ctx.invites, b4a.toHex(Invite.parse(invite).id))
    if (!live) return invite
    const pass = Pass.seal(devices, { ...fields, epochs: keyring.all(), invite })
    const id = b4a.toHex(Identity.randomBytes(16))
    await from.database.call(ADD, { id, to, pass, createdAt: Date.now() })
    return invite
  }

  async _inviteById(id, opts) {
    const { me } = this.context.entry
    const { data: listed } = await get(me.handles, id)
    if (!listed) throw CeroError.UNKNOWN('handle', id)
    const from = await me.shared.hold(listed.type, { id })
    try {
      return await this._inviteFrom({ ...opts, from })
    } finally {
      await from.close()
    }
  }

  takeInvites() {
    const ctx = this.context
    const look = () => this._takeAll(look).catch((err) => ctx.closing || ctx.onerror(err))
    look()
    const off = touched(ctx.database, PASSES, look)
    return () => {
      off()
      for (const { stop } of this._looks.values()) stop.abort()
      return Promise.all(this._watching)
    }
  }

  async _takeAll(look) {
    const { database, entry } = this.context
    const { me } = entry
    const turn = ++this._turn
    const rows = await database.view.find(`@${database.ns}/${PASSES}`, {}).toArray()
    const mine = rows.filter((row) => row.to === me.identity.id)
    mine.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    const found = new Map()
    const counts = new Map()
    for (const row of mine) {
      const pass = openPass(me.identity, row.pass)
      const type = pass?.data && b4a.toString(pass.data)
      if (!type || !me.device.spec.handles?.[type] || (await this._used(row, pass))) continue
      counts.set(row.by, (counts.get(row.by) ?? 0) + 1)
      if (counts.get(row.by) > PASS_LOOKS) continue
      const id = hid.encode(pass.key)
      found.set(id, [...(found.get(id) ?? []), { row, pass, type }])
    }
    if (turn !== this._turn) return
    for (const [id, { stop }] of this._looks) {
      if (found.has(id)) continue
      this._looks.delete(id)
      stop.abort()
    }
    for (const [id, passes] of found) this._look(id, passes, look)
  }

  _look(id, passes, look) {
    const ctx = this.context
    const rows = passes.map(({ row }) => row.id).join()
    const was = this._looks.get(id)
    if (was?.rows === rows) return
    was?.stop.abort()
    const stop = new AbortController()
    this._looks.set(id, { rows, stop })
    const report = (err) => ctx.closing || ctx.onerror(err)
    const watching = this._watch(id, passes, stop.signal, look).catch(report)
    this._watching.add(watching)
    watching.then(() => this._watching.delete(watching))
  }

  async _watch(id, passes, signal, look) {
    const ctx = this.context
    const { me } = ctx.entry
    const readers = passes.map(({ type, pass }) => me.shared.read(type, pass))
    let taken = null
    try {
      const opened = await Promise.allSettled(readers.map((reader) => reader.ready()))
      for (const { reason } of opened) if (reason && !ctx.closing) ctx.onerror(reason)
      const open = (_, i) => opened[i].status === 'fulfilled'
      const left = new Map(passes.map((entry, i) => [entry, readers[i]]).filter(open))
      const databases = [...left.values()].map((reader) => reader.database)
      const chosen = async () => (taken = await this._choose(id, left)) || left.size === 0
      await until(databases, chosen, signal)
    } finally {
      await Promise.all(readers.map((reader) => reader.close().catch(() => {})))
    }
    if (!taken || signal.aborted) return
    const again = () => {
      if (this._looks.get(id)?.stop.signal === signal) this._looks.delete(id)
      look()
    }
    const failed = (err) => ['CLOSED', 'CANCELLED'].includes(err.code) || ctx.onerror(err)
    const ended = (err) => (['DENIED', 'EXPIRED'].includes(err.code) ? again() : failed(err))
    const { invite, key, encryptionKey, epochs } = taken.pass
    join(me, invite, taken.type, { key, encryptionKey, epochs }).then(again, ended)
  }

  async _choose(id, left) {
    let unseen = false
    for (const [entry, reader] of left) {
      const state = await this._read(id, entry, reader)
      if (state === 'live' || (state === 'ended' && !unseen)) return entry
      if (state === 'over') left.delete(entry)
      unseen ||= state === 'unseen'
    }
    return null
  }

  async _read(id, { row, pass }, reader) {
    const { me } = this.context.entry
    if (await this._used(row, pass)) return 'over'
    const { database } = reader
    const invite = b4a.toHex(Invite.parse(pass.invite).id)
    const live = !!(await get(reader.invites, invite)).data
    const spent = `@${database.ns}/${SPENT}`
    if (!live && !(await database.view.get(spent, { id: invite }))) return 'unseen'
    const seated = await promised(reader, me.identity.id)
    await me.shared.markRemoved(reader, live && !seated)
    const { data: listed } = await get(me.handles, id)
    const within = listed && (listed.state ?? 'in') === 'in' && (seated || !live)
    if (!within) return live ? 'live' : 'ended'
    await this._drop(row)
    return 'over'
  }

  async _used(row, pass) {
    const { me } = this.context.entry
    const { data: listed } = await get(me.handles, hid.encode(pass.key))
    const done = listed?.invite === pass.invite && listed.state !== 'asking'
    if (!done && !Invite.parse(pass.invite).expired) return false
    await this._drop(row)
    return true
  }

  async _drop(row) {
    const { database, closing } = this.context
    if (database.writable && !closing) await database.call(DEL, { id: row.id })
  }
}

async function promised(ctx, id) {
  if ((await get(ctx.members, id)).data) return true
  const identity = hid.decode(id)
  const { data: requests } = await get(ctx.requests)
  return requests.some((row) => row.promised && b4a.equals(row.identity, identity))
}

async function checkFree(ctx, id) {
  if (await promised(ctx, id)) throw CeroError.INVALID(id + ' is in already')
  const { data: invites } = await get(ctx.invites)
  const runs = (invite) => invite.to === id && !(invite.expires && invite.expires <= Date.now())
  if (invites.some(runs)) throw CeroError.INVALID(id + ' has an invite already')
}

async function supports(database, action) {
  const at = Math.min(database.version, await database.dispatcher.version(database.view))
  return (database.meta.since?.routes[`@${database.ns}/${action}`] ?? 0) <= at
}

function openPass(identity, pass) {
  try {
    return Pass.open(identity, pass)
  } catch {
    return null
  }
}

export { Members, promised, supports }
