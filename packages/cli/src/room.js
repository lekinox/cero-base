import fs from 'bare-fs'
import path from 'bare-path'
import { cero } from '@cero-base/cero'

import { spec } from '../spec/index.js'
import { isLocked } from './errors.js'

const REFS = ['profile', 'config', 'keys', 'releases', 'signatures', 'members']
const PLAIN = /\p{C}/gu
const KEY = /^[a-z0-9]+$/
const TRIES = 30

export class Room {
  constructor({ dir, name = null, device = null, onchange = noop, me = null, ...opts }) {
    this.dir = dir
    this.name = name
    this.onchange = onchange
    this.opts = { ...opts, name: device }
    this.me = me
    this.shared = !!me
    this.room = null
    this.data = null
    this.devices = 1
    this.streams = []
    this.stale = false
    this.reading = null
  }

  async ready() {
    if (this.shared) return
    fs.mkdirSync(this.dir, { recursive: true })
    this.me = await this.unlocked()
    if (this.name) await this.setName(this.name)
    else await this.named()
  }

  async named() {
    this.name = (await cero.get(this.me.profile)).data?.name || null
  }

  async unlocked() {
    for (let left = TRIES; ; left--) {
      try {
        return await cero(path.join(this.dir, 'data'), spec, this.opts)
      } catch (err) {
        if (!left || !isLocked(err)) throw err
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
  }

  async setName(name) {
    this.name = plain(name).trim().slice(0, 40)
    await cero.set(this.me.profile, { name: this.name })
  }

  async list() {
    const { data } = await cero.get(this.me.app)
    return data.map(({ id, name }) => ({ id, name: plain(name) }))
  }

  projects(onchange) {
    const stream = cero.watch(this.me.app)
    stream.on('data', onchange)
    return stream
  }

  create(name) {
    return this.enter({ name })
  }

  join(invite) {
    return this.enter({ invite })
  }

  async enter(target) {
    const room = await cero.open(this.me.app, target)
    this.room = room
    await this.read()
    this.streams = REFS.map((ref) => cero.watch(room[ref]))
    for (const stream of this.streams) stream.on('data', () => this.read().catch(noop))
  }

  read() {
    this.stale = true
    this.reading ||= this.drain().finally(() => (this.reading = null))
    return this.reading
  }

  async drain() {
    while (this.stale) {
      this.stale = false
      const rows = await Promise.all(REFS.map((ref) => cero.get(this.room[ref])))
      this.data = Object.fromEntries(REFS.map((ref, i) => [ref, rows[i].data]))
      this.devices = (await cero.get(this.me.devices)).data.length
    }
    this.onchange()
  }

  invite() {
    return cero.invite(this.room, { reuse: true })
  }

  async setConfig(config) {
    await cero.set(this.room.config, config)
    await this.read()
  }

  async addKey(key) {
    await cero.put(this.room.keys, { id: this.me.id, key })
    await this.read()
  }

  async release(row) {
    await cero.put(this.room.releases, { id: row.version, ...row })
    await this.read()
  }

  async sign(release, signature) {
    const id = `${release.source}/${this.me.id}`
    await cero.put(this.room.signatures, { id, release: release.source, signature })
    await this.read()
  }

  async announce({ source }) {
    const release = `live/${source}`
    const row = { id: `${release}/${this.me.id}`, release, signature: 'live' }
    await cero.put(this.room.signatures, row)
    await this.read()
  }

  announced({ source }) {
    return this.data.signatures.some((row) => row.release === `live/${source}`)
  }

  get config() {
    const config = this.data?.config
    const valid = isSigners(config) && (!config.next || isSigners(config.next))
    return valid ? config : null
  }

  get title() {
    return plain(this.data?.profile?.name)
  }

  get owner() {
    return this.data.members.find(({ id }) => id === this.me.id)?.role === 'owner'
  }

  get releases() {
    return this.data?.releases.toSorted((a, b) => b.updatedAt - a.updatedAt) || []
  }

  get latest() {
    return this.releases[0] || null
  }

  get live() {
    return this.releases.find((release) => release.live) || null
  }

  get keys() {
    const names = new Map(this.data.members.map(({ id, name }) => [id, plain(name) || 'Someone']))
    const valid = this.data.keys.filter((row) => isKey(row) && names.has(row.id))
    return valid.map(({ id, key }) => ({ id, key, name: names.get(id) }))
  }

  holders(key) {
    const names = this.keys.filter((person) => person.key === key).map(({ name }) => name)
    return names.join(' + ') || 'Not here'
  }

  get people() {
    const keys = new Map(this.keys.map((person) => [person.id, person]))
    return this.data.members.map(({ id, name }) => {
      return keys.get(id) || { id, key: '', name: plain(name) || 'Someone' }
    })
  }

  get others() {
    return this.people.filter(({ id }) => id !== this.me.id)
  }

  get copies() {
    return this.others.length + this.devices - 1
  }

  get removed() {
    return !this.data.members.some(({ id }) => id === this.me.id)
  }

  async remove(id) {
    await cero.del(this.room.members, id)
    await this.read()
  }

  get keyed() {
    return this.data.keys.some(({ id }) => id === this.me.id)
  }

  has(key) {
    return this.data.keys.some((row) => row.id === this.me.id && row.key === key)
  }

  signatures({ source }) {
    return this.data.signatures.filter((row) => row.release === source)
  }

  async close() {
    for (const stream of this.streams) stream.destroy()
    if (this.me && !this.shared) await cero.close(this.me)
  }
}

function isSigners(config) {
  const { publicKeys, quorum } = config || {}
  if (!Array.isArray(publicKeys) || !publicKeys.every((key) => isKey({ key }))) return false
  return Number.isInteger(quorum) && quorum > 0 && quorum <= publicKeys.length
}

function isKey({ key }) {
  return typeof key === 'string' && KEY.test(key)
}

function plain(text) {
  return String(text || '').replace(PLAIN, '')
}

function noop() {}
