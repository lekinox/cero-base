import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import { CeroError } from '@cero-base/core/errors'
import { admission, inTurn } from '@cero-base/core/utils'
import { ACTION_REVOKE, SYNC_WAIT, SYNCS_AT_ONCE } from './constants.js'
import { keysIn } from './keys.js'
import { within } from './wait.js'
import { Tasks } from './tasks.js'
import { supports } from './members.js'
import { get, set } from '../operators/crud.js'

const has = (keys, key) => keys.some((other) => b4a.equals(other, key))
const among = (keys, others) => keys.every((key) => has(others, key))
const empty = b4a.alloc(0)
const same = (a, b) => b4a.equals(a ?? empty, b ?? empty)

const syncs = new WeakMap()

const syncClosed = Tasks.tasked(function syncDevices(me) {
  return syncs.get(me)._syncClosed()
})

async function readDevices(me) {
  // During linking the root can still be applying the removals that preceded this device.
  await me.opening
  const { database, devices } = me
  const [removed, { data }] = await Promise.all([
    database.getRemovedKeys(),
    database.get(devices.name)
  ])
  const standing = data.flatMap((row) => row.key ?? [])
  if (!has(standing, me.identity.device.publicKey)) return null
  return { removed, standing, mark: b4a.concat([...removed, ...standing]) }
}

class Sync {
  constructor(me) {
    this.me = me
    syncs.set(me, this)
    this._unserved = new Set()
    this._asked = false
    this._turns = new WeakMap()
    this._marks = new WeakMap()
    this._keeps = new WeakMap()
  }

  run(ctx) {
    if (!ctx) return this._all()
    const cut = (err) => (ctx.closing || this.me.closing ? false : Promise.reject(err))
    const turn = inTurn(this._turns.get(ctx), () => this._update(ctx)).then(() => true, cut)
    this._turns.set(ctx, turn)
    return turn
  }

  async _all() {
    const open = this.me.shared.live.filter((ctx) => ctx.opened)
    await Promise.all(open.map((ctx) => this.run(ctx)))
    this._asked = true
    try {
      await syncClosed.start(this.me)
    } catch (err) {
      if (err.code !== 'CLOSED') throw err
    }
  }

  async _update(ctx) {
    const { me } = this
    const { database } = ctx
    const lists = await readDevices(me)
    if (!lists?.removed.length) return
    const { removed, standing } = lists
    if (!(await supports(database, ACTION_REVOKE))) return this._keep(ctx, { told: lists.mark })
    const none = { removed: [], standing: [] }
    const told = (await database.getMember(me.identity.id))?.keys ?? none
    const known = among(removed, told.removed) && among(standing, told.standing)
    if (!known || standing.length !== told.standing.length) {
      const { data: seat } = await database.get(ctx.devices.name, hid.encode(database.writerKey))
      const signed = admission(database.key, database.writerKey, database.writerKey)
      const proof = seat?.key && seat.memberId ? null : me.identity.sign(signed)
      const said = { removed: b4a.concat(removed), standing: b4a.concat(standing), proof }
      await database.call(ACTION_REVOKE, said)
    }
    const { data: kept } = await get(me.local['handle-keypairs'], ctx.id)
    if (same(kept?.told, lists.mark)) return
    const quiet = (err) => ctx.closing || ctx.onerror(err)
    this._marks.set(ctx, this._mark(ctx, lists).catch(quiet))
  }

  _keep(ctx, fields) {
    const save = () => set(this.me.local['handle-keypairs'], { id: ctx.id, ...fields })
    const kept = inTurn(this._keeps.get(ctx), save)
    this._keeps.set(ctx, kept)
    return kept
  }

  async _mark(ctx, { removed, mark }) {
    const { database } = ctx
    const { data: seats } = await database.get(ctx.devices.name)
    const lone = seats.length > 0 && seats.every((row) => row.memberId === this.me.identity.id)
    if (!lone && !(await database.waitHeld({ applied: true, except: removed }))) return
    await this._keep(ctx, { told: mark })
  }

  async _syncClosed() {
    let all = true
    do {
      this._asked = false
      all = await this._pass()
    } while (this._asked)
    if (!all) throw CeroError.CLOSED('shared context')
  }

  async _pass() {
    const { me } = this
    const lists = await readDevices(me)
    if (!lists) return true
    const mirrors = me.device.options.extensions.flatMap((extension) => extension.mirror ?? [])
    const stamps = await Promise.all(mirrors.map(({ stamp }) => stamp(me)))
    const stamp = b4a.from(stamps.length ? JSON.stringify(stamps) : '')
    const now = { removed: b4a.concat(lists.removed), standing: b4a.concat(lists.standing), stamp }
    const { data: told } = await get(me.local.told)
    const fields = ['removed', 'standing', 'stamp']
    if (told && fields.every((name) => same(told[name], now[name]))) return true
    const fresh = told && !among(lists.removed, keysIn(told.removed))
    const ids = await this._untold(lists, stamp, fresh)
    let next = 0
    let all = true
    const work = async () => {
      while (next < ids.length && !me.closing) {
        const id = ids[next++]
        const report = (err) => this._report(id, err)
        const done = await this._one(id, lists, stamp, mirrors).catch(report)
        all &&= done === true
      }
    }
    await Promise.all(Array.from({ length: SYNCS_AT_ONCE }, work))
    if (me.closing) throw CeroError.CLOSED('shared context')
    if (all) await set(me.local.told, now)
    return all
  }

  _report(id, err) {
    if (err.code === 'TIMEOUT' && this._unserved.has(id)) return
    this._unserved.add(id)
    this.me.onerror(err)
  }

  async _untold({ removed, mark }, stamp, fresh) {
    const { me } = this
    const { data: kept } = await get(me.local['handle-keypairs'])
    const told = (row) => (!removed.length || same(row.told, mark)) && same(row.stamp, stamp)
    const untold = kept.filter((row) => !told(row))
    if (!fresh) return untold.map((row) => row.id)
    const held = new Set(kept.map((row) => row.id))
    const rest = (await get(me.handles)).data.filter((row) => !held.has(row.id))
    return [...untold, ...rest].map((row) => row.id)
  }

  async _one(id, { removed, mark }, stamp, mirrors = []) {
    const { me } = this
    const { data: listed } = await get(me.handles, id)
    if (!listed?.encryptionKey) return true
    const had = !!me.shared.byId(id)
    const ctx = await me.shared.hold(listed.type, { id, served: SYNC_WAIT })
    let told = false
    try {
      let wrote = false
      for (const { write } of mirrors) wrote = (await write(ctx)) || wrote
      if (mirrors.length) await this._keep(ctx, { stamp })
      const marked = this._marks.get(ctx)
      const heard = wrote ? [marked, ctx.database.waitHeld()] : [marked]
      await within(Promise.all(heard), SYNC_WAIT).catch(() => {})
      const { data: kept } = await get(me.local['handle-keypairs'], id)
      told = !removed.length || same(kept.told, mark)
      return told
    } finally {
      await ctx.close({ idle: had || !told })
    }
  }
}

export { Sync, readDevices }
