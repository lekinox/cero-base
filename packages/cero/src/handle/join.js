import AbortController from 'bare-abort-controller'
import b4a from 'b4a'
import c from 'compact-encoding'
import safetyCatch from 'safety-catch'
import { Identity } from '@cero-base/core/identity'
import { epochEntries } from '@cero-base/core/database/encryption'
import { Pairing } from '@cero-base/core/pairing'
import { Invite } from '@cero-base/core/invite'
import hid from 'hypercore-id-encoding'
import { CeroError } from '@cero-base/core/errors'
import { TIMEOUT } from '../lib/constants.js'

export const join = {
  /**
   * Join a child handle by invite. The caller waits up to `timeout`; the join itself goes on
   * until it is admitted, denied or expired, across restarts, and the handle then arrives
   * with the `handle` event.
   *
   * @param {string} invite
   * @param {string} type
   * @param {JoinChildOpts} [opts]
   * @returns {Promise<Handle>}
   * @private
   */
  async _join(invite, type, { timeout = TIMEOUT } = {}) {
    const { key } = Invite.parse(invite)
    const known = await this._joined(type, key)
    if (known) return known

    const id = hid.encode(key)
    const start = Date.now()
    let { data: row } = await this.store.get('handles', id)
    // a room being left is asked again once it is left
    if (row?.state === 'leaving') {
      await wait(null, this._left(id), timeout)
      row = (await this.store.get('handles', id)).data
    }
    // a join another device of this identity asks with is waited on here, not asked again
    const theirs =
      row?.state === 'asking' &&
      row.invite === invite &&
      !(await this._asked(id, invite, row.writer))
    const join = theirs ? null : this._start(invite, type)
    // a row in a room this identity lost its seat in is not the join landing: it lands once it moved on
    const stale = !!row && (row.state || 'in') === 'in'
    const left = timeout && Math.max(1, timeout - (Date.now() - start))
    await wait(join, this._landed(id, invite, join, stale), left)
    return this._load(type, id)
  },

  /** @private */
  _left(id) {
    return new Promise((resolve, reject) => {
      const done = (err) => {
        off()
        this.off('close', onclose)
        if (err) reject(err)
        else resolve()
      }
      const check = async () => {
        const { data: row } = await this.store.get('handles', id)
        if (row?.state !== 'leaving') done(null)
      }
      const off = this.store.onUpdate('handles', () => check().catch(done))
      const onclose = () => done(CeroError.CLOSED('Handle'))
      this.once('close', onclose)
      check().catch(done)
    })
  },

  // what an open waits on: the row, wherever the join is carried, or an error here its row has no state for
  /** @private */
  _landed(id, invite, join, stale) {
    return new Promise((resolve, reject) => {
      const done = (err) => {
        off()
        this.off('close', onclose)
        if (err) reject(err)
        else resolve()
      }
      const check = async () => {
        const { data: row } = await this.store.get('handles', id)
        // the row of another invite is a join this one takes over, unless it took this one over
        const ours = row?.invite === invite || (!!join && row?.invite === join.invite)
        const state = ours && (row.state || 'in')
        if (state && state !== 'in') stale = false
        if (state === 'in' && !stale && row.encryptionKey) done(null)
        else if (OVER[state && state.toUpperCase()]) done(ENDS[state](row.reason))
      }
      const off = this.store.onUpdate('handles', () => check().catch(done))
      const onclose = () => done(CeroError.CLOSED('Handle'))
      this.once('close', onclose)
      join?.done.catch(done)
      check().catch(done)
    })
  },

  // the device that asked holds the writer the answer is sealed to
  /** @private */
  async _asked(id, invite, writer) {
    const { data: kept } = await this.local.store.get('handle-keypairs', id)
    // a row from before rows named their writer is the ask of the device that kept its invite
    return kept?.invite === invite && (!writer || hid.encode(kept.publicKey) === writer)
  },

  // one join a handle, whoever waits on it: it goes on until its row says how it ended, and a close only pauses it
  /** @private */
  _start(invite, type, pass = null) {
    const id = hid.encode(Invite.parse(invite).key)
    let join = this._joining.get(id)
    if (!join) {
      join = {
        id,
        type,
        invite: null,
        pass,
        writer: null,
        waiting: 0,
        end: null,
        running: null
      }
      join.done = new Promise((resolve, reject) => {
        join.resolve = resolve
        join.reject = reject
      })
      join.done.catch(safetyCatch)
      this._joining.set(id, join)
    }
    // a join past its reply enters with those keys: a newer invite waits on it, and one waiting
    // for a reply takes the keys a pass hands it. A pass waits for another pass's join to end
    const other = join.invite !== invite && !(pass && join.pass && join.invite)
    if ((other || (pass && !join.pass)) && !join.entering) {
      join.pass = pass
      this._run(join, invite)
    }
    return join
  },

  // a newer invite takes over from an older attempt: the writer stays, so a reply to the older one still lands
  /** @private */
  async _run(join, invite) {
    join.invite = invite
    join.writer = null
    join.running?.abort()
    const running = (join.running = new AbortController())
    const settle = (end, value) => {
      this._joining.delete(join.id)
      end(value)
    }
    try {
      const { pass } = join
      const taken = pass && (await this._take(join, invite, running.signal))
      const id = pass ? hid.encode(pass.key) : await this._ask(join.type, invite)
      const writer = (join.writer = await this._loadKeyPair(id))
      const { data: row } = await this.store.get('handles', id)
      // the keys, or a denial, are on the row before the reply is let go: a restart opens the handle, or
      // reads how its join ended, without joining again
      const keep = async (answer) => {
        if (!(answer instanceof Error)) return this._stand(id, 'joining', keys(answer))
        // counted before its row says how it ended: a waiter hears that row
        join.alone = !join.waiting
        await this._over(id, answer, { invite, writer })
      }
      const spec = pickHandle(this.spec, join.type)
      const { identity, mailbox } = this
      const opts = { identity, spec, writer, keep, timeout: 0, signal: running.signal }
      const reply = taken
        ? { ...pass, writer }
        : row.encryptionKey
          ? { ...row, epochs: row.epochs ? c.decode(epochEntries, row.epochs) : [], writer }
          : await Pairing.join(mailbox, invite, opts)
      // an abort stops no reply already in hand: the newer attempt enters
      if (running !== join.running) return taken?._end()
      join.entering = true
      await this._stand(id, 'joining', keys(reply))
      const child = await this._enter(join.type, reply, invite, taken)
      // every waiter takes its own hold once the row reads in: this one is let go, idle until the app opens it
      child.close().catch(this._onerror)
      settle(join.resolve, child)
    } catch (err) {
      if (running !== join.running) return
      // work a close broke hears the close, whichever resource went first; an answer read as it closes still ends it
      if (this.closing && !OVER[err.code]) err = CeroError.CLOSED('Handle')
      const end = join.end || err
      // counted before its row says how it ended: a waiter hears that row
      const alone = join.alone ?? !join.waiting
      // a close pauses the join, anything else ends it, and its row says how
      const report = (err) => this.closing || this._onerror(err)
      if (end.code !== 'CLOSED') {
        await this._over(join.id, end, { invite, writer: join.writer }).catch(report)
      }
      if (err.code !== 'CLOSED' && alone) this._onerror(err)
      settle(join.reject, end)
    }
  },

  // ends it for good from any device: its row reads cancelled, so no device and no restart carries it on
  /** @private */
  async _cancel(invite) {
    const root = this.root
    const id = hid.encode(Invite.parse(invite).key)
    if (!(await root._over(id, CeroError.CANCELLED()))) return false
    const join = root._joining.get(id)
    if (join) {
      root._stop(join, CeroError.CANCELLED())
      await join.done.catch(safetyCatch)
    }
    return true
  },

  // the latest ask stands: a request of this device's writer its row no longer carries, cancelled,
  // deleted or asked again under another invite on any device, is taken back. One whose row ended
  // otherwise is let go
  /** @private */
  async _check(ask) {
    const { data: row } = await this.store.get('handles', ask.handle)
    const { data: kept } = await this.local.store.get('handle-keypairs', ask.handle)
    const state = row && (row.state || 'in')
    const mine = !!kept && b4a.equals(kept.publicKey, ask.publicKey)
    const asks = state === 'asking' || state === 'joining'
    if (mine && asks && row.writer === ask.id) return
    // a seated row names no writer
    const ended = row && !asks && state !== 'cancelled' && (!row.writer || row.writer === ask.id)
    const same = ended && row.invite === ask.invite
    // let in on another device, this one's join stops and its writer, which may never have claimed,
    // goes: the room opens here as on any device of hers
    const elsewhere =
      same &&
      state === 'in' &&
      !this._loading.has(ask.handle) &&
      ![...this.children].some((c) => c.id === ask.handle)
    if (same && !elsewhere) return this.local.store.del('asks', ask.id)
    // only the join that asks with this writer stops: one still choosing its writer may ask anew
    const join = this._joining.get(ask.handle)
    if (join?.writer && b4a.equals(join.writer.publicKey, ask.publicKey)) {
      this._stop(join, CeroError.CANCELLED())
    }
    if (elsewhere) {
      await this._forget(ask.handle, ask)
      return this.local.store.del('asks', ask.id)
    }
    if (this._taking.has(ask.id)) return
    this._taking.add(ask.id)
    this._takeBack(ask)
      .catch((err) => this.closing || this._onerror(err))
      .finally(() => this._taking.delete(ask.id))
  },

  // announced until a peer or a mirror holds it, `KEPT` at most; its writer goes with it, unless its
  // cancelled row tells a launch this device asked
  /** @private */
  async _takeBack(ask) {
    if (ask.createdAt >= Date.now() - KEPT) await this._announce(ask.type, ask)
    await this.local.store.del('asks', ask.id)
    const { data: row } = await this.store.get('handles', ask.handle)
    if (row?.state !== 'cancelled' || row.writer !== ask.id) await this._forget(ask.handle, ask)
  },

  // a launch of the device that asked announces the cancel again, and once a peer or a mirror holds
  // it, the writer and the cancelled row go
  /** @private */
  async _retract({ id, type }) {
    const { data: kept } = await this.local.store.get('handle-keypairs', id)
    if (!kept?.invite) return
    this._announce(type, kept)
      .then(() => this._forget(id, kept))
      .catch((err) => this.closing || this._onerror(err))
  },

  /** @private */
  _announce(type, { invite, publicKey, secretKey }) {
    const spec = pickHandle(this.spec, type)
    return Pairing.cancel(this.mailbox, invite, { spec, writer: { publicKey, secretKey } })
  },

  // a held cancel takes its writer, and the row it ended, unless a join since took them over
  /** @private */
  async _forget(id, { publicKey, invite }) {
    const { data: kept } = await this.local.store.get('handle-keypairs', id)
    if (kept?.invite !== invite || !b4a.equals(kept.publicKey, publicKey)) return
    await this.local.store.del('handle-keypairs', id)
    const { data: row } = await this.store.get('handles', id)
    if (row?.state === 'cancelled' && row.writer === hid.encode(publicKey)) {
      await this.store.del('handles', id)
    }
  },

  /** @private */
  _stop(join, end) {
    join.end = end
    join.running?.abort()
  },

  // a join's row: `asking` with its invite and no keys. A join that ended under this invite ends the same way again
  /** @private */
  async _ask(type, invite, given = null) {
    const { key } = Invite.parse(invite)
    const id = hid.encode(key)
    const { data: row } = await this.store.get('handles', id)
    const state = row && (row.state || 'in')
    // the writer this device asks with: fixed before the join is written, so a resumed one hears the reply to it
    const { data: kept } = await this.local.store.get('handle-keypairs', id)
    // an ask another device made since is the one that stands: this device asks anew in its place
    const latest =
      state === 'asking' &&
      !!kept &&
      (row.writer ? row.writer === hid.encode(kept.publicKey) : kept.invite === row.invite)
    const mine = !!kept?.invite && (state === 'joining' || latest)
    if (mine && (state === 'joining' || row.invite === invite)) return id
    if (ENDS[state] && row.invite === invite) throw ENDS[state](row.reason)
    // a pass's join asks with the writer its join is written with, whatever ask stood before
    const writer = given || (mine ? kept : Identity.randomKeyPair())
    await this._saveKeyPair(id, writer, invite)
    // a room another device of this identity already has the keys of is joined with them
    if (state === 'joining') return id
    // a room she left is asked again under any invite, the one she came in with too
    if (state === 'left' && row.invite === invite) await this.store.call('del-handle', { id })
    const ts = Date.now()
    const { publicKey, secretKey } = writer
    await this.store.call('add-handle', {
      id,
      type,
      key,
      name: null,
      createdAt: ts,
      updatedAt: ts,
      state: 'asking',
      invite,
      writer: hid.encode(publicKey)
    })
    const ask = { id: hid.encode(publicKey), handle: id, type, invite, publicKey, secretKey }
    await this.local.store.put('asks', ask)
    return id
  },

  // a join's row moves on once: a step run again finds it there
  /** @private */
  async _stand(id, state, fields) {
    const { data: row } = await this.store.get('handles', id)
    if (!row || row.state === state) return
    await this.store.set('handles', { id, state, ...fields })
  },

  // how a join ended, on its row, which keeps none of the keys it was handed, and whether it did. A
  // join ends only its own ask, a cancel the one that stands under any invite of the room
  /** @private */
  async _over(id, err, join) {
    const state = OVER[err.code]
    const { data: row } = await this.store.get('handles', id)
    // a join ends its own request once it chose its writer, one seated or over stays as it reads
    const own = !join || (!!join.writer && row?.writer === hid.encode(join.writer.publicKey))
    const ends =
      (row?.state === 'asking' && own) || (row?.state === 'joining' && state === 'denied')
    if (!state || !ends || (join && row.invite !== join.invite)) return false
    const reason = err.reason ?? null
    try {
      await this.store.set('handles', { id, state, reason, encryptionKey: null, epochs: null })
    } catch (err) {
      // an answer that landed since the read moved the row on
      if (err.code === 'REFUSED') return false
      throw err
    }
    return true
  },

  // a stored writer still admitted reopens without pairing; a removed writer's core is frozen,
  // so that one pairs again with a fresh keypair
  /** @private */
  async _joined(type, key) {
    const { data: existing } = await this.store.get('handles', hid.encode(key))
    if (!existing) return null
    if (existing.type !== type) {
      throw CeroError.INVALID(`handle ${existing.id} is type ${existing.type}, not ${type}`)
    }
    // a join on its way, or one that is over, is its row's to tell
    if (!existing.encryptionKey || (existing.state || 'in') !== 'in') return null
    const known = await this._load(type, existing.id)
    const { data: me } = await known.store.get('members', this.identity.id)
    const { data: device } = await known.store.get('devices', hid.encode(known.store.writerKey))
    // a reader never had a seat, a removed writer lost it
    if (me && (device || me.role === 'reader')) return known
    // the identity's removal is its row's, every device's; a device that alone lost its seat is refused here
    if (!me) await this._ousted(known).catch(safetyCatch)
    await known._end().catch(safetyCatch)
    if (me) throw ENDS.removed()
    return null
  },

  // the rows that ended go, with their keypairs, once the app had `KEPT` to show why; a cancel sooner,
  // at a launch of the device that asked once a peer holds it: another device may yet owe it
  /** @private */
  async _sweep() {
    const old = Date.now() - KEPT
    const gone = []
    for (const state of SWEPT) {
      for (const row of (await this.store.get('handles', { state })).data) {
        if (row.updatedAt < old) gone.push(row.id)
        else if (state === 'cancelled') await this._retract(row)
      }
    }
    if (!gone.length) return
    await this.store.tx(async (tx) => {
      for (const id of gone) await tx.del('handles', id)
    })
    for (const id of gone) await this.local.store.del('handle-keypairs', id)
  },

  // the joins on their way go on, with nobody waiting; the mailbox sends what its outbox kept
  /** @private */
  async _carryOn() {
    // the rows not settled, through their index: never every handle
    for (const state of ['asking', 'joining']) {
      for (const { id, type, invite, writer, encryptionKey } of (
        await this.store.get('handles', { state })
      ).data) {
        // an answer is heard by the device that asked, and the keys on a row seat any device
        if (encryptionKey || (await this._asked(id, invite, writer))) this._start(invite, type)
      }
    }
    for (const { id, type } of (await this.store.get('handles', { state: 'leaving' })).data) {
      this._depart(type, id)
    }
    // a join another device ended stops here
    for (const join of [...this._joining.values()]) {
      // its own denial, which it wrote
      if (join.alone !== undefined) continue
      const { data: row } = await this.store.get('handles', join.id)
      if (row?.invite === join.invite && OVER[row.state?.toUpperCase()]) {
        this._stop(join, ENDS[row.state](row.reason))
      }
    }
    for (const ask of (await this.local.store.get('asks')).data) await this._check(ask)
  }
}

// the states a row ends in, read through their index at launch, and how long one stays
export const SWEPT = ['cancelled', 'denied', 'expired', 'removed', 'left']

const KEPT = 30 * 24 * 60 * 60 * 1000

// how a join ends, as its row says it and as `open` throws it
const OVER = { DENIED: 'denied', EXPIRED: 'expired', CANCELLED: 'cancelled' }

const ENDS = {
  denied: (reason) => CeroError.DENIED(reason || null),
  expired: () => CeroError.EXPIRED(),
  cancelled: () => CeroError.CANCELLED(),
  // the invite it was let in with is one minted before its removal
  removed: () => CeroError.DENIED('removed')
}

// the keys a pairing reply delivered, as a join's row keeps them
export const keys = ({ encryptionKey, epochs }) => ({
  encryptionKey,
  epochs: c.encode(epochEntries, epochs)
})

/**
 * Wait for a join as one of its waiters, but stop waiting after `ms`; the join itself goes on.
 *
 * @param {{ waiting: number } | null} join  The join carried here, which reports its errors to the app with none waiting.
 * @param {Promise<void>} landed
 * @param {number} ms  `0` waits as long as the join takes.
 * @returns {Promise<void>}
 */
async function wait(join, landed, ms) {
  if (join) join.waiting++
  let timer = null
  const timeout = new Promise((resolve, reject) => {
    if (!ms) return
    timer = setTimeout(() => reject(CeroError.TIMEOUT('join')), ms)
  })
  try {
    return await Promise.race([landed, timeout])
  } finally {
    clearTimeout(timer)
    if (join) join.waiting--
  }
}

export function pickHandle(spec, type) {
  const h = spec.handles?.[type]
  if (!h) throw CeroError.UNKNOWN('handle type', type)
  return h
}
