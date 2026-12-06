import b4a from 'b4a'
import c from 'compact-encoding'
import { discoveryKey } from 'hypercore-crypto'
import safetyCatch from 'safety-catch'
import { epochEntries } from '@cero-base/core/database/encryption'
import { read } from '../push/index.js'
import hid from 'hypercore-id-encoding'
import { filter, can, inTurn, WRITE } from '@cero-base/core/utils'
import { CeroError } from '@cero-base/core/errors'

export const topics = {
  /** @private */
  _onTopics(fn) {
    this.on('topics', fn)
    return () => this.off('topics', fn)
  },

  /** @private */
  async _topics(query) {
    if (typeof query === 'string') {
      const { data } = await this.local.store.get('topics', query)
      return { data: data && listing(data) }
    }
    const rows = (await this.local.store.get('topics')).data
    return listed(rows.map(listing), query)
  },

  // one pass at a time, failed or not: two overlapping could put back a row the later one deleted. A call while a
  // pass waits to start joins it; `child` is the handle whose writers changed, none follows the root's rows
  /** @private */
  _index(child = null) {
    if (this._queued) {
      if (child) this._queued.children.add(child)
      else this._queued.root = true
      // a failed pass reaches onerror once, through the call that queued it: joined calls only wait for it
      return this._indexing.catch(() => {})
    }
    const queued = (this._queued = { root: !child, children: new Set(child ? [child] : []) })
    const run = async () => {
      this._queued = null
      if (this.closing || this.closed) return
      try {
        if (queued.root) await this._follow()
      } finally {
        // their writers are read whether or not the root's rows were, each on its own
        for (const child of queued.children) await this._topic(child).catch(this._onerror)
      }
    }
    this._indexing = inTurn(this._indexing, run)
    return this._indexing
  },

  // a handle on its way to closing writes the writers it last applied while its store still reads, so a removal that
  // landed just before is kept; the root's local store closes after its handles
  /** @private */
  _seal(child) {
    const run = () => this._topic(child, true)
    this._indexing = inTurn(this._indexing, run)
    return this._indexing
  },

  // the topics rows follow the root's handles row by row: those that changed since the last pass that finished, so
  // a launch reads none of the others. A pass with no point to go on from reads them all and drops the rows of
  // handles that are gone
  /** @private */
  async _follow() {
    const { changes, reset, settle } = await this.store.since('handles', 'topics')
    let rows = null
    if (reset) {
      const wanted = new Set(
        changes.filter(({ next }) => topical(next)).map(({ next }) => topicOf(next))
      )
      rows = new Map((await this.local.store.get('topics')).data.map((row) => [row.id, row]))
      for (const id of rows.keys()) {
        if (!wanted.has(id)) await this._drop(id)
      }
    }
    for (const { prev, next } of changes) {
      if (!topical(next)) {
        if (prev?.encryptionKey || !next) await this._drop(topicOf(prev))
        continue
      }
      await this._row(next, rows ? (rows.get(topicOf(next)) ?? null) : undefined)
    }
    await settle()
  },

  // a topics row written or dropped wakes what watches them
  /** @private */
  async _put(row) {
    await this.local.store.put('topics', row)
    this.emit('topics')
  },

  /** @private */
  async _drop(id) {
    await this.local.store.del('topics', id)
    this.emit('topics')
  },

  // who may write to an open handle, on the row the root's pass wrote for it; a handle on its way out is its
  // seal's to read
  /** @private */
  async _topic(child, sealing = false) {
    if (!child.opened || (child.closing && !sealing)) return
    const id = b4a.toHex(child.store.discoveryKey)
    let { data: have } = await this.local.store.get('topics', id)
    if (!have) {
      // the root's pass has not written its row, or failed to: it does now, so the handle's writers are kept
      await this._follow()
      have = (await this.local.store.get('topics', id)).data
      if (!have) return
    }
    const writers = await writersOf(child.store).catch(unread)
    if (sameBytes(have.writers, writers)) return
    // me.topics shows no writers: this one wakes no watch
    await this.local.store.put('topics', { ...have, writers })
  },

  // one handle's topics row, written when it differs from `have`, the row there is, read when not given. Who may
  // write is read off the handle while it is open here, and kept as it was otherwise
  /** @private */
  async _row(h, have) {
    const id = topicOf(h)
    // a handle on its way out is its seal's to read
    const child = [...this.children, ...this._pending].find(
      (c) => c.opened && !c.closing && c.id === h.id
    )
    if (have === undefined) have = (await this.local.store.get('topics', id)).data
    const row = {
      id,
      handle: h.id,
      type: h.type,
      key: h.key,
      name: h.name ?? null,
      encryptionKey: h.encryptionKey ?? null,
      epochs: h.epochs && c.decode(epochEntries, h.epochs).length ? h.epochs : null,
      writers: child ? await writersOf(child.store).catch(unread) : (have?.writers ?? null)
    }
    if (!same(have, row)) await this._put(row)
  },

  // a push about one of this device's handles, verified against its own cores
  /** @private */
  async _receive(payload) {
    // a suspended storage answers no read: the cold entry serves a push while the app sleeps
    if (this._sus.suspended) throw CeroError.INVALID('receive: the app is suspended')
    return read(this.store.store.storage, this.spec, payload, this.local.store)
  }
}

// a push is heard only for a handle this identity is in or joining, with its keys
const TOPICAL = new Set(['in', 'joining'])

export function topical(row) {
  return !!row?.encryptionKey && TOPICAL.has(row.state || 'in')
}

// a local list read as a collection reads: one row by id, or the rows a query keeps
function listed(rows, query = {}) {
  if (typeof query === 'string') return { data: rows.find((row) => row.id === query) ?? null }
  const data = filter(rows, query)
  return { data, total: data.length, size: data.length }
}

// the push topic of a handles row, which keys its topics row
const topicOf = ({ key }) => b4a.toHex(discoveryKey(key))

// what me.topics shows of a topics row: none of the keys it keeps
const listing = ({ id, handle, type, name }) => ({ id, handle, type, name })

// a topics row still describes its handle
function same(row, next) {
  return (
    !!row &&
    row.handle === next.handle &&
    row.type === next.type &&
    (row.name ?? null) === next.name &&
    b4a.equals(row.key, next.key) &&
    sameBytes(row.encryptionKey, next.encryptionKey) &&
    sameBytes(row.epochs, next.epochs) &&
    sameBytes(row.writers, next.writers)
  )
}

// the keys that may write to a handle now: the devices of its members whose role writes
async function writersOf(db) {
  const [devices, members] = await Promise.all([db.get('devices'), db.get('members')])
  const writes = new Set(members.data.filter((m) => can(m.role, WRITE)).map((m) => m.id))
  return b4a.concat(devices.data.filter((d) => writes.has(d.memberId)).map((d) => hid.decode(d.id)))
}

// a handle whose writers do not read accepts nobody
function unread(err) {
  safetyCatch(err)
  return null
}

export function sameBytes(a, b) {
  return a && b ? b4a.equals(a, b) : (a ?? null) === (b ?? null)
}
