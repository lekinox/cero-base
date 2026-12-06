import b4a from 'b4a'
import c from 'compact-encoding'
import safetyCatch from 'safety-catch'
import { epochEntries } from '@cero-base/core/database/encryption'
import hid from 'hypercore-id-encoding'
import { CeroError } from '@cero-base/core/errors'
import { REFUSALS } from '../lib/constants.js'

export const members = {
  /** @private */
  _rotate() {
    return this.store.rotate()
  },

  /** @private */
  _dial(opts) {
    const calls = this.root._calls
    if (!calls) throw CeroError.INVALID('dial needs the calls() extension in the build')
    return calls.dial(this, opts)
  },

  /** @private */
  _removed(id) {
    return this.store.removed(id)
  },

  /** @private */
  async _leave() {
    if (!this.parent) throw CeroError.INVALID('the root cannot be left')
    // leaving is written on the root row: behind there, nothing is done
    if (this.parent.store.behind !== null) throw CeroError.BEHIND(this.parent.store.behind)
    // what the room refuses of her removal is refused here, before the row says leaving
    const { data: members } = await this.store.get('members')
    const others = members.filter((m) => m.id !== this.identity.id)
    const owner = members.some((m) => m.id === this.identity.id && m.role === 'owner')
    if (owner && others.length && !others.some((m) => m.role === 'owner')) {
      throw CeroError.INVALID('the last owner cannot leave: make another member an owner first')
    }
    const root = this.root
    // her removal is on the room's log before the call resolves: the row carries the rest
    const out = root.store
      .set('handles', { id: this.id, state: 'leaving' })
      .then(() => this.store.del('members', this.identity.id))
    root._leaving.set(this.id, out)
    try {
      await out
    } finally {
      root._leaving.delete(this.id)
    }
  },

  // a leaving row is carried by every device of the identity seated in its room: its removal of
  // herself, held by another device or a mirror, then the row goes
  /** @private */
  _depart(type, id) {
    if (this._departing.has(id)) return
    const run = async () => {
      if (!(await this._loadKeyPair(id))) return
      await this._leaving.get(id)?.catch(safetyCatch)
      const child = await this._load(type, id)
      try {
        const out = await child.store.removed(this.identity.id)
        // a launch finds a leave the app closed under before her removal was appended
        if (!out) await child.store.del('members', this.identity.id)
        await child.store.held()
        if (out === 'removed') return
        const { data: row } = await this.store.get('handles', id)
        if (row?.state !== 'leaving') return
        await this.store.tx(async (tx) => {
          await tx.set('handles', { id, state: 'left' })
          await tx.del('handles', id)
        })
      } finally {
        await child._end()
      }
    }
    const going = run()
      .catch((err) => err.code !== 'CLOSED' && this._onerror(err))
      .finally(() => this._departing.delete(id))
    this._departing.set(id, going)
  },

  // a device that applies its own identity's removal writes it on the row, with who removed her; `out`, a seat
  // she holds no more with no removal to read, as a seat of hers that never counted there, with why
  // the room turned it away
  /** @private */
  async _ousted(child, out = false) {
    const { data: row } = await this.store.get('handles', child.id)
    // only a seat held is lost: a row asking or joining is a rejoin under way, one ended is over
    if (!row || !['in', 'leaving'].includes(row.state || 'in')) return
    const removal = await child.store.removal(this.identity.id)
    const refusal = removal ? null : await refused(child.store, this.identity)
    if (!removal && !refusal && !out) return
    const fields = { by: removal?.by ?? null, reason: refusal?.reason || null }
    const ended = { state: 'removed', ...fields, encryptionKey: null, epochs: null }
    await this.store.set('handles', { id: child.id, ...ended })
  },

  // a handle's epochs ride in its root row, which only the identity's devices read: one that
  // opens the handle later reads history with them, since envelopes in the log address a device.
  // Written once the root holds no device it removed, which would read them there
  /** @private */
  _carry(child) {
    const save = async () => {
      const epochs = c.encode(epochEntries, child.store.keyring.all())
      const { data: row } = await this.store.get('handles', child.id)
      if (!row || b4a.equals(row.epochs || b4a.alloc(0), epochs)) return
      if (!(await this.store.rotated())) return
      await this.store.set('handles', { id: row.id, epochs })
    }
    // read when the row changes, and when an announcement applies: it is learned only after that
    const read = async () => {
      const { data: row } = await this.store.get('handles', child.id)
      if (row?.epochs) await child.store.learn(c.decode(epochEntries, row.epochs))
    }
    const touches = (name) => (touched) => touched.has('*') || touched.has(name)
    // a store that closed under the read or the write says nothing: the next open carries them
    const report = (err) => err.code === 'CLOSED' || this._onerror(err)
    const onepoch = () => save().catch(report)
    const onroot = (touched) => touches('handles')(touched) && read().catch(report)
    const onchild = (touched) => touches('epochs')(touched) && read().catch(report)
    child.store.on('epoch', onepoch)
    child.store.on('update', onchild)
    this.store.on('update', onroot)
    this.store.on('epoch', onepoch)
    child._onclose(() => {
      child.store.off('epoch', onepoch)
      child.store.off('update', onchild)
      this.store.off('update', onroot)
      this.store.off('epoch', onepoch)
    })
    // one that rotated before it is carried, as a room made while the root owes a rotation
    if (child.store.keyring.seq > 0) read().then(save).catch(report)
  }
}

// how the room turned away a seat this device took that never counted: no member row, and its writer refused
async function refused(db, identity) {
  if ((await db.get('members', identity.id)).data) return null
  return turned(db)
}

// the room turned this device's writer away, under `invite` when one is named
export async function turned(db, invite = null) {
  const refusal = await db.view.get(`@${db.ns}/${REFUSALS}`, { id: hid.encode(db.writerKey) })
  return refusal && (!invite || !refusal.invite || refusal.invite === invite) ? refusal : null
}
