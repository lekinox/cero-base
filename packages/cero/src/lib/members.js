import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import AbortController from 'bare-abort-controller'
import { Invite, Pairing } from '@cero-base/core'
import { Pass } from '@cero-base/core/pairing'
import { keyedTurn } from '@cero-base/core/utils'
import { STATUS, PASSES, PASS_LOOKS, SPENT } from './constants.js'
import { inviteFrom, promised } from './passes.js'
import { until } from './wait.js'
import { get, put, del } from '../operators/crud.js'
import { join } from '../operators/join.js'

const DEL = 'del-pass'

class Members extends Pairing {
  constructor(ctx, opts) {
    super(opts)
    this.context = ctx
    this._inviting = new Map()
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
      this._listing = this._listing.then(list).catch((err) => !ctx.closing && ctx.onerror(err))
    })
  }

  async invite(opts) {
    const invite =
      opts?.from == null
        ? await super.invite(opts)
        : await keyedTurn(this._inviting, opts.to, () => inviteFrom(this.context, opts))
    await this._listing
    return invite
  }

  takeInvites() {
    const ctx = this.context
    const look = () => this._takeAll(look).catch((err) => !ctx.closing && ctx.onerror(err))
    look()
    const off = ctx.database.onUpdate(PASSES, look)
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
    const report = (err) => !ctx.closing && ctx.onerror(err)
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
    const within = listed && listed.status === STATUS.IN && (seated || !live)
    if (!within) return live ? 'live' : 'ended'
    await this._drop(row)
    return 'over'
  }

  async _used(row, pass) {
    const { me } = this.context.entry
    const { data: listed } = await get(me.handles, hid.encode(pass.key))
    const done = listed?.invite === pass.invite && listed.status !== STATUS.ASKING
    if (!done && !Invite.parse(pass.invite).expired) return false
    await this._drop(row)
    return true
  }

  async _drop(row) {
    const { database, closing } = this.context
    if (database.writable && !closing) await database.call(DEL, { id: row.id })
  }
}

function openPass(identity, pass) {
  try {
    return Pass.open(identity, pass)
  } catch {
    return null
  }
}

export { Members }
