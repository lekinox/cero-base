import AbortController from 'bare-abort-controller'
import b4a from 'b4a'
import safetyCatch from 'safety-catch'
import z32 from 'z32'
import { Identity } from '@cero-base/core/identity'
import { Pairing, Pass } from '@cero-base/core/pairing'
import { Invite } from '@cero-base/core/invite'
import hid from 'hypercore-id-encoding'
import { CeroError } from '@cero-base/core/errors'
import { LOOKS, NS, PASSES, SPENT, TIMEOUT } from '../lib/constants.js'
import { SWEPT, keys, pickHandle } from './join.js'

export const invites = {
  // the root's invite is for a device of yours: one, confirmed by hand, carrying the identity the
  // device checks its chain against
  /** @private */
  async _invite(opts = {}) {
    if (opts.from != null) return this._seat(opts)
    if (this.parent) {
      const invite = await this._pair.invite(opts)
      // a close right after the invite must not drop the row that reopens this handle at boot
      await this._saved
      return invite
    }
    const { ttl = '2h' } = opts
    return this._pair.invite({ role: 'owner', confirm: true, ttl, data: this.identity.publicKey })
  },

  /** @private */
  async _revoke(invite) {
    return this._pair.revoke(invite)
  },

  // accepting on the root links the device: this one attests its key
  /** @private */
  async _answer(id, { accept, role, reason }) {
    // a ring is the room's own row in me.local.rings
    if (!accept && id === this.id && this.root._calls) return this.root._calls.deny(this, reason)
    if (!accept) return this._pair.deny(id, reason)
    if (this.parent) return this._pair.accept(id, { role })
    const { data: row } = await this.store.get('requests', id)
    if (!row) throw CeroError.UNKNOWN('request', id)
    return this._pair.accept(id, { proof: this.identity.link(row.key) })
  },

  // a handle with invites is reopened at boot, so its joins are answered whenever we are online,
  // not only while the app has the handle open
  /** @private */
  _serve(child) {
    if (!child._pair) return
    const save = async () => {
      const { serving } = child._pair
      if (serving === child._serving) return
      child._serving = serving
      if (!serving) return this.local.store.del('serving', child.id)
      await this.local.store.put('serving', { id: child.id, type: child.type })
    }
    // one at a time, so an invite can wait for its row
    const queue = () => {
      child._saved = (child._saved || Promise.resolve()).then(save).catch(this._onerror)
    }
    child._pair.on('serving', queue)
    queue()
  },

  /** @private */
  async _reserve() {
    for (const { id, type } of (await this.local.store.get('serving')).data) {
      this._load(type, id).then(reserved, (err) => {
        if (err.code === 'UNKNOWN') return this.local.store.del('serving', id).catch(safetyCatch)
        // a close cut it short: the room is served again at the next launch
        if (err.code === 'CLOSED') return
        this._onerror(err)
      })
    }
  },

  // a room as a pass's keys open it, apart from any open here
  /** @private */
  _apart(type, { key, encryptionKey, epochs }, keyPair) {
    const spec = pickHandle(this.spec, type)
    const namespace = `${NS}/handle/${type}/${randomNs()}`
    return this._room({ spec, namespace, key, encryptionKey, epochs, keyPair })
  },

  // a pass's join, its invite seen in its room by the look that took it: asked, written and seated
  // by this device's own claim. Null when that takes longer: it goes on as a plain join
  /** @private */
  async _take(join, invite, signal) {
    const { type, pass } = join
    const id = hid.encode(pass.key)
    const spec = pickHandle(this.spec, type)
    const { data: kept } = await this.local.store.get('handle-keypairs', id)
    const { publicKey, secretKey } = kept?.invite === invite ? kept : Identity.randomKeyPair()
    const writer = (join.writer = { publicKey, secretKey })
    // asked before its join is written: a retry, or the latest ask, finds its writer
    await this._ask(type, invite, writer)
    await Pairing.write(this.mailbox, invite, { identity: this.identity, spec, writer })
    const child = this._apart(type, pass, writer)
    try {
      await child.ready()
      const { store } = child
      const err = await store.claim({ timeout: TIMEOUT }).catch((err) => err)
      if (signal.aborted) throw CeroError.CLOSED('join')
      if (!err) return child
      // another device of hers took the invite first: this one sits beside it, on a writer of its own
      if (err.code === 'DENIED' && (await promised(store, this.identity))) {
        await this._saveKeyPair(id, Identity.randomKeyPair(), invite)
        await this._stand(id, 'joining', keys(pass))
      } else if (err.code !== 'TIMEOUT') {
        throw err
      }
    } catch (err) {
      await child._end().catch(safetyCatch)
      throw err
    }
    await child._end()
    return null
  },

  // the passes for this identity in a room open here, read as it opens, whenever its seats change
  // and when a join one of them began ends: each room they name is looked at once, for all of them
  /** @private */
  async _passes(from) {
    const mine = this._looks.get(from)
    if (!mine) return
    // a read begun since has the newer rows: it sets the looks
    const turn = ++mine.turn
    const { store } = from
    const rows = await store.view.find(`@${store.ns}/${PASSES}`, {}).toArray()
    rows.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    const rooms = new Map()
    const left = new Map()
    for (const row of rows) {
      if (row.to !== this.identity.id) continue
      const pass = opens(this.identity, row.pass)
      const type = pass?.data && b4a.toString(pass.data)
      if (!type || !this.spec.handles?.[type]) continue
      if (await this._spent(from, row, pass)) continue
      // each opens a room: the newest of one member, so that none holds this device or another's passes up
      const count = (left.get(row.by) || 0) + 1
      left.set(row.by, count)
      if (count > LOOKS) continue
      const id = hid.encode(pass.key)
      rooms.set(id, [...(rooms.get(id) || []), { row, pass, type }])
    }
    if (turn !== mine.turn || this._looks.get(from) !== mine) return
    for (const [id, look] of mine.rooms) {
      if (rooms.has(id)) continue
      look.stop.abort()
      mine.rooms.delete(id)
    }
    for (const [id, passes] of rooms) this._look(from, id, passes)
  },

  // one look a room for the passes that name it, begun again only once they are others
  /** @private */
  _look(from, id, passes) {
    const { rooms } = this._looks.get(from)
    const rows = passes.map((entry) => entry.row.id).join()
    const was = rooms.get(id)
    if (was?.rows === rows) return
    was?.stop.abort()
    const look = { rows, stop: new AbortController() }
    rooms.set(id, look)
    this._watch(from, id, passes, look).catch((err) => this.closing || this._onerror(err))
  },

  // the room its passes name, open as nobody until each has its end, each through the keys it
  // holds: its invite is read there before anything is written. The newest she can still take is
  // joined; one she sits in already, or whose invite ended with her in, goes; one that ended waits
  // for every newer one to show; one that opens nothing keeps no other waiting
  /** @private */
  async _watch(from, id, passes, look) {
    const { signal } = look.stop
    const readers = passes.map(({ type, pass }) =>
      this._apart(type, pass, Identity.randomKeyPair())
    )
    const left = new Map()
    let taken = null
    try {
      const ready = await Promise.allSettled(readers.map((reader) => reader.ready()))
      for (const [i, { status, reason }] of ready.entries()) {
        if (status === 'fulfilled') left.set(passes[i], readers[i])
        else if (!this.closing) this._onerror(reason)
      }
      const read = async () => {
        let unseen = false
        for (const [entry, reader] of left) {
          const { store } = reader
          // a join of the room that ended since, under its invite, is its end
          if (await this._spent(from, entry.row, entry.pass)) {
            left.delete(entry)
            continue
          }
          const inviteId = b4a.toHex(Invite.parse(entry.pass.invite).id)
          const live = !!(await store.get('invites', inviteId)).data
          if (!live && !(await store.view.get(`@${store.ns}/${SPENT}`, { id: inviteId }))) {
            unseen = true
            continue
          }
          // a seat lost, or one that never counted there, ends on the root before she asks again: the
          // room holds neither her nor a promise to her at a seat made after she was out. Only an invite
          // she can still take says so: one that ended is read in a room that may not hold her join yet
          const seated = await promised(store, this.identity)
          await this._ousted(reader, live && !seated)
          const { data: row } = await this.store.get('handles', id)
          if (row && (row.state || 'in') === 'in' && (seated || !live)) {
            left.delete(entry)
            await this._delPass(from, entry.row)
          } else if (live || !unseen) {
            taken = entry
            return true
          }
        }
        return left.size === 0
      }
      const stores = [...left.values()].map((reader) => reader.store)
      await until(stores, read, signal)
    } finally {
      await Promise.all(readers.map((reader) => reader._end().catch(safetyCatch)))
    }
    if (!taken || signal.aborted) return
    const join = this._start(taken.pass.invite, taken.type, taken.pass)
    const again = () => {
      const mine = this._looks.get(from)
      if (!mine) return
      // the room's join ended under another invite: these are looked at again
      if (join.invite !== taken.pass.invite && mine.rooms.get(id) === look) mine.rooms.delete(id)
      return this._passes(from)
    }
    join.done.then(again, again).catch((err) => this.closing || this._onerror(err))
  },

  /** @private */
  async _delPass(from, row) {
    if (from.store.writable && !from.closing && !from.closed) {
      await from.store.call('del-pass', { id: row.id })
    }
  },

  // a pass goes once its join is in or ended, or it ran out. A room in under another invite is a
  // seat she may have lost since, unheard on a device that keeps it closed
  /** @private */
  async _spent(from, row, pass) {
    const { data: was } = await this.store.get('handles', hid.encode(pass.key))
    const state = was && (was.state || 'in')
    const done = was?.invite === pass.invite && (state === 'in' || SWEPT.includes(state))
    if (!done && !Invite.parse(pass.invite).expired) return false
    await this._delPass(from, row)
    return true
  }
}

// whether `check` comes to hold as the views of these rooms update, read one at a time: false once stopped
async function until(dbs, check, signal) {
  let wake = null
  const heard = () => wake?.()
  for (const db of dbs) {
    db.on('update', heard)
    db.on('close', heard)
  }
  signal.addEventListener('abort', heard)
  try {
    while (!signal.aborted) {
      // listened for before the read: an update during it is read after
      const next = new Promise((resolve) => (wake = resolve))
      if (await check()) return true
      await next
    }
    return false
  } finally {
    for (const db of dbs) {
      db.off('update', heard)
      db.off('close', heard)
    }
    signal.removeEventListener('abort', heard)
  }
}

// whether a room let this identity in, by any of its devices
export async function promised(db, identity) {
  if ((await db.get('members', identity.id)).data) return true
  const { data: requests } = await db.get('requests')
  return requests.some((row) => row.promised && b4a.equals(row.identity, identity.publicKey))
}

// what a pass holds for this device; a malformed one, or none of its boxes, is nothing
function opens(identity, pass) {
  try {
    return Pass.open(identity, pass)
  } catch {
    return null
  }
}

export function randomNs() {
  return z32.encode(Identity.randomBytes(8))
}

// the hold a boot took on a handle to serve its invites goes back once it serves none
function reserved(child) {
  const release = (serving) => {
    if (serving) return
    child._pair.off('serving', release)
    child.close().catch(child._onerror)
  }
  child._pair.on('serving', release)
  release(child._pair.serving)
}
