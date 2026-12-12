import b4a from 'b4a'
import { CeroError } from '@cero-base/core'
import { Blobs } from '@cero-base/core/blobs'
import { checkType, servedType, encodeId, decodeId } from '@cero-base/core/blobs/codec'
import { blobEpochKey } from '@cero-base/core/database/encryption'
import { fileOf } from './device.js'
import { changedPart } from './changes.js'
import { ACTION_ADD_FILE, FILE_UNSERVED, waits } from './constants.js'

class Files {
  constructor(ctx) {
    this.ctx = ctx
    this.refs = { files: { kind: 'collection' } }
    this._stores = new Map()
    this._served = new Set()
  }

  get rows() {
    return this._batch ?? this.ctx.database
  }

  over(batch) {
    return Object.assign(Object.create(this), { _batch: batch })
  }

  async get(name, query) {
    const found = await this.rows.get(name, query)
    const resolve = (row) => this._resolve(row)
    return {
      ...found,
      data: Array.isArray(found.data) ? found.data.map(resolve) : resolve(found.data)
    }
  }

  filed(ref, found) {
    if (!found?.data || !ref.store.refs?.[ref.name]?.files?.length) return found
    const one = (row) => this._filed(ref, row)
    return { ...found, data: Array.isArray(found.data) ? found.data.map(one) : one(found.data) }
  }

  _filed(ref, row) {
    const fields = ref.store.refs?.[ref.name]?.files?.filter((name) => row[name] != null)
    if (!fields?.length) return row
    const out = { ...row }
    for (const field of fields) {
      if (!this._serves(out[field])) this.get(this.ctx.files.name, out[field]).catch(() => {})
      out[field] = this.file(out[field])
    }
    return out
  }

  watch(name, query) {
    return this.ctx.database.watch(name, query)
  }

  resolving(ref) {
    const { device } = this.ctx.entry.me
    const mine = ref.store === this
    if (!mine && !ref.store.refs?.[ref.name]?.files?.length) return (found) => found
    const one = (row, unserved) => (mine ? this._resolve(row, unserved) : this._filed(ref, row))
    const unserved = new Set()
    let [held, out, pruned] = [[], [], device.pruned]
    return (found) => {
      const list = Array.isArray(found?.data)
      if (!list) return found?.data ? { ...found, data: one(found.data) } : found
      if (pruned !== device.pruned) {
        pruned = device.pruned
        for (const row of held) unserved.add(row)
      }
      const part = changedPart(held, found.data)
      for (const row of held.slice(part.start, part.start + part.drop)) unserved.delete(row)
      for (const row of [...unserved]) unserved.delete(row) && one(row, unserved)
      const fresh = part.rows.map((row) => one(row, unserved))
      out = [...out.slice(0, part.start), ...fresh, ...out.slice(part.start + part.drop)]
      held = found.data
      return { ...found, data: out.slice() }
    }
  }

  async put(name, { data, type, name: called = null, from = null }) {
    checkType(type)
    const store = await this._writing()
    const id = encodeId(store.key, await store.put(data), type)
    await this.rows.call(ACTION_ADD_FILE, { id, name: called, stamp: store.stamp, from })
    return { data: this._resolve({ id, name: called, stamp: store.stamp }) }
  }

  del(name, id) {
    return this.rows.del(name, id)
  }

  async close() {
    const { device } = this.ctx.entry.me
    for (const entry of this._served) device.served.delete(entry)
    device.pruned++
    await Promise.all([...this._stores.values()].map((store) => store.close()))
  }

  async _writing() {
    const { ctx } = this
    const { storage, network } = ctx.entry.me.device
    const stamp = ctx.database.keyring.current || 0
    const name = (stamp ? 'blobs-' + stamp : 'blobs') + (ctx === ctx.entry.me ? '' : '/' + ctx.id)
    const made = () =>
      new Blobs({ store: storage.store, network, encryptionKey: this._key(stamp), name })
    if (!this._stores.has(stamp)) this._stores.set(stamp, Object.assign(made(), { stamp }))
    const store = this._stores.get(stamp)
    await store.ready()
    if (!ctx.closing) this._serve(b4a.toHex(store.key), this._key(stamp))
    return store
  }

  _key(stamp) {
    const { database } = this.ctx
    const entropy = stamp && database.keyring.entropy(stamp)
    return stamp ? entropy && blobEpochKey(entropy) : database.encryptionKey
  }

  _serve(entry, key) {
    this.ctx.entry.me.device.served.set(entry, key)
    this._served.add(entry)
  }

  async bytes(id) {
    const { ctx } = this
    const { coreKey, blobId } = decodeId(id)
    const { data: row } = await ctx.database.get(ctx.files.name, id)
    const encryptionKey = row && this._key(row.stamp)
    if (!encryptionKey) throw CeroError.UNKNOWN('file', id)
    const { store } = ctx.entry.me.device.storage
    const blobs = new Blobs({ store, key: coreKey, encryptionKey })
    try {
      await blobs.ready()
      return await blobs.get(blobId, { timeout: waits.file })
    } catch (err) {
      if (err.code === 'REQUEST_TIMEOUT') throw CeroError.TIMEOUT('file ' + id)
      throw err
    } finally {
      await blobs.close()
    }
  }

  file(id) {
    const { blobId, type } = decodeId(id)
    const url = this.ctx.entry.me.device.files.getLink(id)
    return { id, type, size: blobId.byteLength, url }
  }

  _serves(id) {
    const { coreKey, blobId, type } = decodeId(id)
    const { served } = this.ctx.entry.me.device
    const entry = fileOf(coreKey, blobId, servedType(type) === type ? type : FILE_UNSERVED)
    return served.has(b4a.toHex(coreKey)) || served.has(entry)
  }

  _resolve(row, unserved) {
    if (!row) return row
    const { coreKey, blobId, type } = decodeId(row.id)
    const log = b4a.equals(coreKey, this.ctx.database.key)
    const key = !log && this._key(row.stamp)
    const own = this.ctx.entry.me.device.served.has(b4a.toHex(coreKey))
    const served = servedType(type) === type ? type : FILE_UNSERVED
    if (key && !own) this._serve(fileOf(coreKey, blobId, served), key)
    else if (!key && !log) unserved?.add(row)
    return { ...row, ...this.file(row.id) }
  }
}

export { Files }
