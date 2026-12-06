import b4a from 'b4a'
import c from 'compact-encoding'
import { hash } from 'hypercore-crypto'
import safetyCatch from 'safety-catch'
import { Identity } from '@cero-base/core/identity'
import { epochEntries } from '@cero-base/core/database/encryption'
import hid from 'hypercore-id-encoding'
import { admission } from '@cero-base/core/utils'
import { NS, TIMEOUT } from '../lib/constants.js'
import { pickHandle } from './join.js'
import { sameBytes } from './topics.js'

export const removals = {
  // a device removed from the root is out of every handle: its chain is static, so a handle is
  // told the identity's keys the root removed and those it seats, by a device that stands there,
  // when that is not what it was told. One compare at a time: two would tell it twice. It is
  // marked told only once a peer holds what was written within `timeout`: null till then
  /** @private */
  _prune(child, stamp, timeout = SERVED) {
    const run = async () => {
      try {
        const told = await this._compare(child, timeout)
        return told && (stamp === undefined || (await this._teach(child, stamp, timeout)))
      } catch (err) {
        // one that closes as it is told is told again, at its next open or pass
        if (this.closing || child.closing || child.closed) return false
        throw err
      }
    }
    const pruning = child._pruning ? child._pruning.then(run) : run()
    child._pruning = pruning.catch(safetyCatch)
    return pruning
  },

  // covered once it holds what the root holds, or this device has nothing to tell it by: a reader
  // tells from her own core, a seatless write, in a room at the version that brings it. One below
  // it is marked for this build, so a pass opens it again only for a build that may bring it there
  /** @private */
  async _compare(child, timeout) {
    if (child.closing || child.closed) return false
    const removed = await this.store.removals()
    if (removed.length === 0) return true
    const { data: rows } = await this.store.get('devices')
    const standing = rows.filter((row) => row.key).map((row) => row.key)
    const { store } = child
    const at = Math.min(store.version, await store.dispatcher.version(store.view))
    if ((store.meta.since?.routes[`@${store.ns}/revoke`] ?? 0) > at) {
      if (store.writable) await this._unseat(child, removed)
      return this._record(child, { told: below(digest(removed, standing), store.meta) }, timeout)
    }
    if (!has(standing, this.identity.device.publicKey)) return false
    // a root that lags has fewer removed than the handle was told: those add up, and stay
    const told = await store.told(this.identity.id)
    const same =
      removed.every((key) => has(told.removed, key)) &&
      standing.length === told.standing.length &&
      standing.every((key) => has(told.standing, key))
    if (child.closing || child.closed) return false
    if (!same) {
      // a row with no key, or no member, tells nothing by: the proof does
      const { data: seat } = await store.get('devices', hid.encode(store.writerKey))
      const proof =
        seat?.key && seat.memberId
          ? null
          : this.identity.sign(admission(store.key, store.writerKey, store.writerKey))
      await store.call('revoke', {
        removed: b4a.concat(removed),
        standing: b4a.concat(standing),
        proof
      })
    }
    return this._record(child, { told: digest(removed, standing) }, timeout)
  },

  // what the extensions tell a room this device may write in, stamped once it is told
  /** @private */
  async _teach(child, stamp, timeout) {
    if (child.store.writable) for (const { tell } of this._tellers) await tell(child)
    return this._record(child, { stamp }, timeout)
  },

  // an open room too: the app may close it before a peer holds what it was told
  /** @private */
  async _record(child, marks, timeout) {
    const { data } = await this.local.store.get('handle-keypairs', child.id)
    if (data && Object.keys(marks).every((k) => sameBytes(data[k], marks[k]))) return true
    // a removal counts once a device that stands has it: a peer that holds it may be the removed one
    const removed = marks.told ? await this.store.removals() : null
    const holds = await reached(child.store, this.identity.id, removed, timeout)
    if (child.closing || child.closed) return false
    if (!holds) return null
    await this._mark(child.id, marks)
    return true
  },

  // what a room was told, kept on its keypair row
  /** @private */
  async _mark(id, marks) {
    const { data } = await this.local.store.get('handle-keypairs', id)
    if (!data || Object.keys(marks).every((k) => sameBytes(data[k], marks[k]))) return
    await this.local.store.put('handle-keypairs', { ...data, ...marks })
  },

  // a handle that has no route to be told by loses the removed device's seats one by one
  /** @private */
  async _unseat(child, removed) {
    const { data: rows } = await child.store.get('devices')
    for (const row of rows) {
      // a sibling this root has not heard of yet is no removal: only its record is
      if (row.memberId !== this.identity.id || !row.key || !has(removed, row.key)) continue
      if (child.closing || child.closed) return
      await child.store.del('devices', row.id)
    }
  },

  /** @private */
  async _pruneAll() {
    for (const child of this.children) await this._prune(child)
  },

  // the closed rooms are told too, by a pass over those this device has a writer in, and every room
  // the identity is in for a removal since this device stood, when the root's device lists or the
  // extensions' stamp are not the ones last told to all of them. One pass at a time: a call while
  // one waits to start joins it
  /** @private */
  _tellClosed() {
    if (this._retell) return this._telling
    this._retell = true
    const run = () => {
      this._retell = false
      return this._pass().catch((err) => this.closing || this._onerror(err))
    }
    this._telling = (this._telling ?? Promise.resolve()).then(run)
    return this._telling
  },

  /** @private */
  async _pass() {
    if (this.closing) return
    const lists = await this._lists()
    const stamp = await this._stamp()
    // the build too: one that may bring revoke to a room found below it opens that room again
    const seen = hash([stamp ?? b4a.alloc(0), built(this.spec)])
    const { data: told } = await this.local.store.get('told')
    const listed =
      told &&
      (!lists ||
        (sameBytes(told.removed, lists.removed) && sameBytes(told.standing, lists.standing)))
    if (listed && sameBytes(told.stamp, seen)) return
    // a writer in a room is the writer keypair this device keeps for it
    const rooms = []
    const held = new Set()
    for (let after; ;) {
      const { data } = await this.local.store.get('handle-keypairs', { gt: after, limit: PAGE })
      for (const row of data) {
        held.add(row.id)
        if ((lists && !(await this._marked(row, lists))) || !sameBytes(row.stamp, stamp)) {
          rooms.push({ id: row.id, used: row.used ?? 0 })
        }
      }
      if (data.length < PAGE) break
      after = data[data.length - 1].id
    }
    // a room no device that stands may have opened is told a removal too: this device takes a seat.
    // One the root held when this device first stood is told by the devices that stood then
    if (lists && told && keysIn(lists.removed).some((key) => !has(keysIn(told.removed), key))) {
      for (const { id } of (await this.store.get('handles', { state: 'in' })).data) {
        if (!held.has(id)) rooms.push({ id, used: 0 })
      }
    }
    rooms.sort((a, b) => b.used - a.used)
    let next = 0
    let covered = true
    const tell = async () => {
      while (next < rooms.length && !this.closing) {
        const { id } = rooms[next++]
        const done = await this._tellOne(id, stamp, lists?.marked).catch((err) => {
          if (!this.closing) this._onerror(err)
          return false
        })
        if (!done) covered = false
      }
    }
    await Promise.all(Array.from({ length: TELLING }, tell))
    if (!covered || this.closing) return
    const { removed, standing } = lists ?? told ?? {}
    await this.local.store.set('told', { removed, standing, stamp: seen })
  },

  // a room told what the root holds, or found below the version that brings revoke by this build
  /** @private */
  async _marked(row, lists) {
    if (sameBytes(row.told, lists.marked)) return true
    if (!row.told) return false
    const { data: handle } = await this.store.get('handles', row.id)
    const spec = handle && this.spec.handles?.[handle.type]
    return Boolean(spec) && sameBytes(row.told, below(lists.marked, spec.meta))
  },

  // the root's device lists, 32-byte keys back to back, when there is a removal to tell and this
  // device stands to tell it
  /** @private */
  async _lists() {
    const removed = await this.store.removals()
    if (removed.length === 0) return null
    const { data: devices } = await this.store.get('devices')
    const standing = devices.filter((row) => row.key).map((row) => row.key)
    if (!has(standing, this.identity.device.publicKey)) return null
    const marked = digest(removed, standing)
    return { removed: b4a.concat(removed), standing: b4a.concat(standing), marked }
  },

  // what the extensions tell the rooms, as one digest: null when they tell nothing
  /** @private */
  async _stamp() {
    const stamps = await Promise.all(this._tellers.map(({ stamp }) => stamp()))
    if (stamps.every((s) => s === null)) return null
    return hash(b4a.from(JSON.stringify(stamps)))
  },

  // a closed room opened only to be told: nothing handed to the app. One open here runs the same
  // compare, behind its own. One no peer serves yet is untold for now and holds no other room:
  // it waits closed for its turn, a few at a time, and reports its wait once per removal
  /** @private */
  async _tellOne(id, stamp, marked, turn = false) {
    const open = [...this.children].find((c) => c.id === id)
    if (open) return this._prune(open, stamp)
    const loading = this._loading.get(id)
    if (loading) {
      const child = await loading.catch(() => null)
      return child ? this._prune(child, stamp) : false
    }
    if (this._tellings.has(id)) return false
    if (!turn && this._waiting.has(id)) {
      this._waiting.set(id, { stamp, marked })
      return false
    }
    const telling = this._tellRoom(id, stamp, marked, turn)
    const done = () => this._tellings.delete(id)
    this._tellings.set(id, telling.then(done, done))
    // set aside once it is closed, so its turn opens it again
    const told = await telling
    if (told !== null) return told
    this._wait(id, stamp, marked)
    return false
  },

  /** @private */
  _wait(id, stamp, marked) {
    this._waiting.set(id, { stamp, marked })
    if (this._waiters >= TELLING) return
    this._waiters++
    this._turns()
  },

  /** @private */
  async _turns() {
    try {
      while (this._waiting.size && !this.closing) {
        const [[id, { stamp, marked }]] = this._waiting
        this._waiting.delete(id)
        await this._tellOne(id, stamp, marked, true).catch((err) => {
          if (!this.closing) this._onerror(err)
        })
      }
    } finally {
      this._waiters--
    }
  },

  // null when no peer serves it yet, or holds what it was told: set aside for a turn
  /** @private */
  async _tellRoom(id, stamp, marked, turn) {
    const { data: row } = await this.store.get('handles', id)
    // a room left on another device has no row; one still being joined is told by its own open
    if (!row?.encryptionKey) return true
    const { type, key, encryptionKey, epochs } = row
    const kept = await this._loadKeyPair(id)
    const keyPair = kept || Identity.randomKeyPair()
    // stored before its claim is on the log: a retry claims with it, never with another
    if (!kept) {
      const { publicKey, secretKey } = keyPair
      await this.local.store.put('handle-keypairs', { id, publicKey, secretKey })
    }
    const child = this._room({
      spec: pickHandle(this.spec, type),
      namespace: `${NS}/handle/${type}/${id}`,
      key,
      encryptionKey,
      epochs: epochs ? c.decode(epochEntries, epochs) : undefined,
      keyPair: /** @type {KeyPair} */ (keyPair)
    })
    try {
      await child.ready()
      if (!child.store.writable && child.store.length === 0) {
        if (!turn && !(await served(child.store, SERVED))) return null
        try {
          await child.store.claim({ timeout: TIMEOUT, own: true })
        } catch (err) {
          if (this.closing || child.closing || child.closed) return false
          if (err.code === 'TIMEOUT') {
            const { data } = await this.local.store.get('handle-keypairs', id)
            if (!marked || sameBytes(data?.waited, marked)) return false
            await this._mark(id, { waited: marked })
          }
          this._onerror(err)
          return false
        }
      }
      const told = await this._prune(child, stamp, turn ? TIMEOUT : SERVED)
      // told after its pass ended: the next one records the rooms covered
      if (told && turn) this._tellClosed()
      // one no peer held on its turn waits for the next pass, not another turn
      return turn ? Boolean(told) : told
    } finally {
      await child._end().catch(safetyCatch)
    }
  }
}

// what a room is told of an identity's device keys, as one value to hold it against
function digest(removed, standing) {
  return hash([hash(b4a.concat(removed)), hash(b4a.concat(standing))])
}

// the mark of a room below the version that brings revoke, for the build that found it there
function below(marked, meta = {}) {
  return hash([marked, b4a.from(JSON.stringify([meta.version, meta.since?.routes]))])
}

function built(spec) {
  const handles = Object.values(spec.handles ?? {})
  return hash(b4a.from(JSON.stringify(handles.map(({ meta = {} }) => [meta.version, meta.since]))))
}

// the closed rooms a pass tells at once, and those that wait for a peer at once; the keypairs it
// reads at a time; how long a pass waits for a peer to serve a room, or to hold what it wrote
// there, before it sets it aside
const TELLING = 4

const PAGE = 1000

const SERVED = 2000

// whether a peer serves a room within `timeout`: its members reach the view
function served(store, timeout) {
  return new Promise((resolve) => {
    const done = (found) => {
      clearTimeout(timer)
      store.off('update', check)
      store.off('close', done)
      resolve(!!found)
    }
    const check = () =>
      store.get('members', { limit: 1 }).then(
        (res) => res.data.length > 0 && done(true),
        () => done(false)
      )
    const timer = setTimeout(done, timeout)
    store.on('update', check)
    store.once('close', done)
    check()
  })
}

// whether a peer holds every block this device wrote to a room within `timeout`, or with `removed`
// a device there that is neither this one nor a removed one applied them: one where only the
// identity's own devices write has no other member to hear it
async function reached(store, id, removed, timeout) {
  const { data: devices } = await store.get('devices')
  // an empty view has not shown yet who else writes there
  if (devices.length > 0 && devices.every((row) => row.memberId === id)) return true
  if (removed) return store.heard(removed, timeout).catch(() => false)
  let timer = null
  const late = new Promise((resolve) => (timer = setTimeout(resolve, timeout, false)))
  try {
    return await Promise.race([store.held().then(() => true), late])
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

function has(keys, key) {
  return keys.some((k) => b4a.equals(k, key))
}

function keysIn(bytes) {
  const keys = []
  for (let i = 0; i < (bytes?.byteLength || 0); i += 32) keys.push(bytes.subarray(i, i + 32))
  return keys
}
