import b4a from 'b4a'
import c from 'compact-encoding'
import hid from 'hypercore-id-encoding'
import crypto from 'hypercore-crypto'
import { CeroError } from '@cero-base/core'
import { verify, decrypt, topic } from '@cero-base/core/push'
import { epochEntries } from '@cero-base/core/database/encryption'
import { subscribe, can, inTurn, WRITE } from '@cero-base/core/utils'
import { touched } from '../lib/changes.js'
import { TOPICS_TABLE } from '../lib/constants.js'

const heardBy = (me) => (err) => void (me.closing || me.onerror(err))
const topical = (row) => !!row?.encryptionKey && ['in', 'joining'].includes(row.state ?? 'in')
const topicOf = ({ key }) => b4a.toHex(crypto.discoveryKey(key))
const shown = (row) => row && { id: row.id, handle: row.handle, type: row.type, name: row.name }

class Topics {
  constructor(me) {
    this.me = me
    this.refs = { topics: { kind: 'collection' } }
    this._watching = new Set()
    this._turn = null
    this._queued = null
  }

  async get(name, query) {
    const found = await this.me.device.storage.get(TOPICS_TABLE, query)
    return { ...found, data: Array.isArray(found.data) ? found.data.map(shown) : shown(found.data) }
  }

  watch(name, query) {
    const watch = (fn) => this._watching.add(fn) && (() => this._watching.delete(fn))
    return subscribe({ get: () => this.get(name, query), watch })
  }

  async read(payload) {
    if (this.me.suspended) throw CeroError.INVALID('suspended')
    const { storage, spec } = this.me.device
    return read(storage.store.storage, spec, payload, storage)
  }

  follow(ctx = null) {
    if (this._queued) {
      if (ctx) this._queued.contexts.add(ctx)
      else this._queued.list = true
      return this._turn.catch(() => {})
    }
    const queued = (this._queued = { list: !ctx, contexts: new Set(ctx ? [ctx] : []) })
    const pass = async () => {
      this._queued = null
      if (this.me.closing) return
      try {
        if (queued.list) await this._list()
      } finally {
        for (const ctx of queued.contexts) await this._writers(ctx).catch(this.me.onerror)
      }
    }
    return (this._turn = inTurn(this._turn, pass))
  }

  track(ctx) {
    const follow = () => this.follow(ctx).catch(heardBy(this.me))
    const offs = [ctx.members, ctx.devices].map(({ name }) => touched(ctx.database, name, follow))
    follow()
    return () => offs.forEach((off) => off())
  }

  seal(ctx) {
    this._turn = inTurn(this._turn, () => this._writers(ctx, true))
    return this._turn.catch(heardBy(this.me))
  }

  async _list() {
    const { storage } = this.me.device
    const { name } = this.me.handles
    const { changes, reset, settle } = await this.me.database.since(name, TOPICS_TABLE)
    let rows = null
    if (reset) {
      const listed = new Set(
        changes.filter(({ next }) => topical(next)).map(({ next }) => topicOf(next))
      )
      rows = new Map((await storage.get(TOPICS_TABLE)).data.map((row) => [row.id, row]))
      for (const id of rows.keys()) if (!listed.has(id)) await this._write('del', id)
    }
    for (const { prev, next } of changes) {
      if (topical(next)) await this._row(next, rows ? (rows.get(topicOf(next)) ?? null) : undefined)
      else if (topical(prev) || !next) await this._write('del', topicOf(prev))
    }
    await settle()
  }

  async _row(listed, have) {
    const id = topicOf(listed)
    const open = this.me.shared.contexts.find((ctx) => ctx.id === listed.id && !ctx.closing)
    if (have === undefined) have = (await this.me.device.storage.get(TOPICS_TABLE, id)).data
    const { id: handle, type, key, name = null, encryptionKey } = listed
    const epochs =
      listed.epochs && c.decode(epochEntries, listed.epochs).length ? listed.epochs : null
    const writers = open ? await writersOf(open) : (have?.writers ?? null)
    const row = { id, handle, type, key, name, encryptionKey, epochs, writers }
    if (!same(have, row)) await this._write('put', row)
  }

  async _write(op, row) {
    await this.me.device.storage[op](TOPICS_TABLE, row)
    for (const fn of this._watching) fn()
  }

  async _writers(ctx, sealing = false) {
    if (!ctx.database?.opened || (ctx.closing && !sealing)) return
    const { storage } = this.me.device
    const id = b4a.toHex(ctx.database.discoveryKey)
    let { data: have } = await storage.get(TOPICS_TABLE, id)
    if (!have) {
      await this._list()
      have = (await storage.get(TOPICS_TABLE, id)).data
      if (!have) return
    }
    const writers = await writersOf(ctx)
    if (!sameBytes(have.writers, writers)) await storage.put(TOPICS_TABLE, { ...have, writers })
  }
}

const sameBytes = (a, b) => (a && b ? b4a.equals(a, b) : (a ?? null) === (b ?? null))

function same(row, next) {
  const plain = ['handle', 'type', 'name'].every((field) => (row?.[field] ?? null) === next[field])
  const bytes = ['key', 'encryptionKey', 'epochs', 'writers']
  return !!row && plain && bytes.every((field) => sameBytes(row[field], next[field]))
}

async function writersOf({ database, members, devices }) {
  try {
    const writes = (await database.get(members.name)).data.filter(({ role }) => can(role, WRITE))
    const writing = new Set(writes.map((member) => member.id))
    const seats = (await database.get(devices.name)).data
    const seated = seats.filter((seat) => writing.has(seat.memberId))
    return b4a.concat(seated.map((seat) => hid.decode(seat.id)))
  } catch {
    return null
  }
}

const keysOf = (bytes) =>
  Array.from({ length: (bytes?.byteLength ?? 0) / 32 }, (_, i) =>
    bytes.subarray(i * 32, i * 32 + 32)
  )

async function read(storage, spec, payload, local) {
  const id = topic(payload)
  const kept = id && (await local.get(TOPICS_TABLE, id)).data
  if (!kept) return null
  const { handle, type, name, key } = kept
  const about = { id: handle, type, name, key, writers: keysOf(kept.writers) }
  const hit = await verify(storage, payload, [about])
  if (!hit) return null
  const row = await rowOf(storage, spec, hit, kept).catch(() => null)
  return { id: handle, type, name, newer: hit.newer, ref: hit.ref, row }
}

async function rowOf(storage, spec, hit, { type, encryptionKey, epochs }) {
  const keys = { encryptionKey, epochs: epochs ? c.decode(epochEntries, epochs) : [] }
  const body = await decrypt(storage, hit, keys)
  return body ? (spec.handles[type].dispatch.decode(body).value ?? null) : null
}

export { Topics, shown, read }
