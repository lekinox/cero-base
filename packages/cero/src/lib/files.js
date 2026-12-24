import b4a from 'b4a'
import { pipelinePromise, Writable } from 'streamx'
import { CeroError } from '@cero-base/core'
import { checkFields, checkRequired } from '@cero-base/core/utils'
import { Blobs } from '@cero-base/core/blobs'
import { checkType, servedType, encodeId, decodeId } from '@cero-base/core/blobs/codec'
import { blobEpochKey } from '@cero-base/core/database/encryption'
import { fileOf } from './device.js'
import { changedPart, replace } from './changes.js'
import { FILE_UNSERVED, WAITS } from './constants.js'

function mapRows(found, one) {
  const { data } = found
  return { ...found, data: Array.isArray(data) ? data.map(one) : one(data) }
}

class Files {
  constructor(ctx) {
    this.ctx = ctx
    this.refs = { files: ctx.database.refs?.files ?? { kind: 'collection' } }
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
    return mapRows(found, (row) => this._resolve(row))
  }

  fill(ref, found) {
    const fields = ref.store.refs?.[ref.name]?.files
    if (!found?.data || !fields?.length) return found
    return mapRows(found, (row) => this._fill(fields, row))
  }

  _fill(fields, row) {
    let out = row
    for (const field of fields) {
      const id = row[field]
      if (id == null) continue
      if (out === row) out = { ...row }
      const decoded = decodeId(id)
      if (!this._serves(decoded)) this.get(this.ctx.files.name, id).catch(() => {})
      out[field] = this.file(id, decoded)
    }
    return out
  }

  watch(name, query) {
    return this.ctx.database.watch(name, query)
  }

  resolving(ref) {
    const { device } = this.ctx.entry.me
    const mine = ref.store === this
    const fields = ref.store.refs?.[ref.name]?.files
    if (!mine && !fields?.length) return (found) => found
    const one = (row, unserved) => (mine ? this._resolve(row, unserved) : this._fill(fields, row))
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
      for (let i = part.start; i < part.start + part.drop; i++) unserved.delete(held[i])
      for (const row of [...unserved]) unserved.delete(row) && one(row, unserved)
      const fresh = part.rows.map((row) => one(row, unserved))
      out = replace(out, part.start, part.drop, fresh)
      held = found.data
      return { ...found, data: out.slice() }
    }
  }

  async put(name, { data, type, ...fields }) {
    checkType(type)
    checkFields(name, this.refs.files, fields)
    checkRequired(name, this.refs.files, fields)
    if ('id' in fields || 'stamp' in fields) throw CeroError.INVALID('reserved file field')
    const row = structuredClone(fields)
    const store = await this._writing()
    const id = encodeId(store.key, await store.put(data), type)
    const saved = await this.rows.put(name, { ...row, id, stamp: store.stamp })
    return this._saved(name, saved)
  }

  async set(
    name,
    { id, type, size, url, stamp, from, memberId, index, createdAt, updatedAt, ...fields }
  ) {
    if (!id) throw CeroError.REQUIRED('file id')
    const saved = await this.rows.set(name, { id, ...fields }, { upsert: false })
    return this._saved(name, saved)
  }

  _saved(name, saved) {
    if (!saved) return { data: null }
    return this._batch ? { data: this._resolve(saved.data) } : this.get(name, saved.data.id)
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

  bytes(id) {
    return this._blob(id, (blobs, blobId) => blobs.get(blobId, { timeout: WAITS.file }))
  }

  download(id) {
    return this._blob(id, async (blobs, blobId) => {
      const { blockOffset: start, blockLength } = blobId
      if (await blobs.core.has(start, start + blockLength)) return
      const parts = this.ctx.own(blobs.createReadStream(blobId, { timeout: WAITS.file }))
      await pipelinePromise(parts, new Writable())
    })
  }

  async _blob(id, fn) {
    const { ctx } = this
    const { coreKey, blobId } = decodeId(id)
    const { data: row } = await ctx.database.get(ctx.files.name, id)
    const encryptionKey = row && this._key(row.stamp)
    if (!encryptionKey) throw CeroError.UNKNOWN('file', id)
    const { store } = ctx.entry.me.device.storage
    const blobs = new Blobs({ store, key: coreKey, encryptionKey })
    try {
      await blobs.ready()
      return await fn(blobs, blobId)
    } catch (err) {
      if (err.code === 'PREMATURE_CLOSE') throw CeroError.CLOSED('context')
      if (err.code === 'REQUEST_TIMEOUT') throw CeroError.TIMEOUT('file ' + id)
      throw err
    } finally {
      await blobs.close()
    }
  }

  file(id, { blobId, type } = decodeId(id)) {
    const url = this.ctx.entry.me.device.files.getLink(id)
    return { id, type, size: blobId.byteLength, url }
  }

  _serves({ coreKey, blobId, type }) {
    const { served } = this.ctx.entry.me.device
    const entry = fileOf(coreKey, blobId, servedType(type) === type ? type : FILE_UNSERVED)
    return served.has(b4a.toHex(coreKey)) || served.has(entry)
  }

  _resolve(row, unserved) {
    if (!row) return row
    const decoded = decodeId(row.id)
    const { coreKey, blobId, type } = decoded
    const log = b4a.equals(coreKey, this.ctx.database.key)
    const key = !log && this._key(row.stamp)
    const own = this.ctx.entry.me.device.served.has(b4a.toHex(coreKey))
    const served = servedType(type) === type ? type : FILE_UNSERVED
    if (key && !own) this._serve(fileOf(coreKey, blobId, served), key)
    else if (!key && !log) unserved?.add(row)
    return { ...row, ...this.file(row.id, decoded) }
  }
}

export { Files }
