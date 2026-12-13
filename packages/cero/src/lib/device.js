import fs from 'fs'
import path from 'path'
import ReadyResource from 'ready-resource'
import FDLock from 'fd-lock'
import BluetoothSwarm from 'ble-swarm'
import b4a from 'b4a'
import crypto from 'hypercore-crypto'
import Hypercore from 'hypercore'
import { Storage, Network, Mailbox, Identity, CeroError } from '@cero-base/core'
import { isOptions } from '@cero-base/core/utils'
import { FileServer } from '@cero-base/core/blobs/server'
import { Mail } from './mail.js'
import { get, put, set, del } from '../operators/crud.js'
import { ME, SWAP_NEXT, SWAP_OLD, FILE_UNSERVED, WAITS, TASKS_TABLE } from './constants.js'
import { overdue } from './wait.js'

const fsp = fs.promises

const DEFAULTS = {
  name: null,
  isMobile: false,
  phraseWords: 12,
  pairingTimeout: 30000,
  maxIdleOpen: 16,
  channel: null,
  bluetooth: {},
  onerror: (err) => console.error(err)
}

class Device extends ReadyResource {
  constructor(dir, spec, { lock = null, ...options } = {}) {
    if (!dir) throw CeroError.REQUIRED('dir')
    if (!spec) throw CeroError.REQUIRED('spec')
    if (!spec.local || !spec.database) throw CeroError.INVALID('spec not built')
    // the table this Cero's build adds last: a spec without it was built by an older one
    if (!spec.local.meta?.refs?.[TASKS_TABLE]) throw CeroError.INVALID('spec too old: rebuild it')
    super()
    const given = Object.entries(options).filter(([, value]) => value !== undefined)
    this.options = { ...DEFAULTS, ...Object.fromEntries(given) }
    const { bluetooth } = this.options
    if (!isOptions(bluetooth)) throw CeroError.INVALID('bluetooth is an object')
    if (typeof (bluetooth.on ?? false) !== 'boolean') throw CeroError.INVALID('on is true or false')
    checkTopic(bluetooth.topic)
    this.dir = dir
    this.spec = spec
    this._path = path.join(dir, 'main')
    const { storageKey } = this.options
    this.storage = new Storage({ dir: this._path, backend: 'bee', spec: spec.local, storageKey })
    this.owner = { trace() {} }
    this.local = refs(this.owner, this.storage)
    this.name = this.options.name
    this.id = this.network = this.mailbox = this.bluetooth = this.tasks = this.files = null
    this.calls = this.mail = this.pulse = null
    this.served = new Map()
    this.links = new Set()
    this.launched = Date.now()
    this.pruned = 0
    this._lock = lock
  }

  async _open() {
    const held = this._lock ?? (await Device.lock(this.dir))
    try {
      await Device.settle(this.dir)
      await this.storage.ready()
      await Device.sweep(this.dir)
    } finally {
      await held.close()
    }
    try {
      const { channel, relays: relayThrough, onerror } = this.options
      this.storage.store.watch((core) => {
        const session = new Hypercore({ core, weak: true })
        for (const fault of ['verification-error', 'invalid-request']) session.on(fault, onerror)
        session.on('conflict', () => onerror(CeroError.CONFLICT('fork on core ' + session.id)))
      })
      const stamped = (await get(this.local.environment)).data?.channel ?? null
      if (stamped === null && channel !== null) await set(this.local.environment, { channel })
      else if (stamped !== channel) throw CeroError.CHANNEL_MISMATCH()
      this.network = new Network({ ...this.options, relayThrough, store: this.storage.store })
      const { inbox, outbox } = this.local
      const { network } = this
      this.mailbox = new Mailbox({ network, inbox: box(inbox), outbox: box(outbox), onerror })
      await this.mailbox.ready()
      this.mail = new Mail(this.mailbox)
      const resolve = (key, asked) => this._keyOf(key, asked)
      this.files = new FileServer({ store: this.storage.store, resolve })
      await this.files.ready()
    } catch (err) {
      await this._close()
      throw err
    }
  }

  _keyOf(key, { blob, type }) {
    const entry = (type) => blob && this.served.get(fileOf(key, blob, type))
    const file = entry(type) ?? (type ? undefined : entry(FILE_UNSERVED))
    const encryptionKey = file ?? this.served.get(b4a.toHex(key))
    return encryptionKey ? { key, encryptionKey } : null
  }

  async follow(me, key, opts) {
    const { follow } = await import('./pulse.js')
    return follow(me, key, opts)
  }

  async remove() {
    await this.close()
    await rm(this._path)
  }

  static async lock(dir) {
    await fsp.mkdir(dir, { recursive: true })
    const held = new FDLock(fs.openSync(path.join(dir, 'main.lock'), 'a'), { wait: true })
    await held.ready()
    return held
  }

  static async settle(dir) {
    const [main, old, incoming] = ['main', SWAP_OLD, SWAP_NEXT + '/main'].map((at) =>
      path.join(dir, at)
    )
    if (!(await exists(old))) return
    if (!(await exists(main))) await fsp.rename((await exists(incoming)) ? incoming : old, main)
    await rm(old)
  }

  static sweep(dir) {
    return rm(path.join(dir, SWAP_NEXT))
  }

  static async commit(dir) {
    const incoming = path.join(dir, SWAP_NEXT, 'main')
    await durable(incoming)
    try {
      await fsp.rename(path.join(dir, 'main'), path.join(dir, SWAP_OLD))
      await fsp.rename(incoming, path.join(dir, 'main'))
    } catch (err) {
      await Device.sweep(dir)
      throw err
    }
    await sync(dir, true)
    await Device.settle(dir)
    await Device.sweep(dir)
  }

  async radio(keyPair) {
    const { on = false, topic, ...options } = this.options.bluetooth
    this.keyPair = keyPair
    const base = crypto.hash(b4a.from(this.options.channel || 'cero-ble'))
    this._topic = (topic) => (topic === undefined ? base : crypto.hash([base, b4a.from(topic)]))
    this.bluetooth = new BluetoothSwarm({
      ...options,
      keyPair,
      topic: this._topic(topic),
      tag: 'cero-ble'
    })
    this.bluetooth.on('connection', (conn) => {
      const link = this.network.inject(conn)
      this.links.add(link)
      link.once('close', () => this.links.delete(link))
      this.emit('link', link)
    })
    this.bluetooth.on('update', () => this.emit('nearby'))
    if (on) await this.bluetooth.start()
  }

  async nearby(on, opts = {}) {
    if (typeof on !== 'boolean') throw CeroError.INVALID('nearby takes true or false')
    const other = !isOptions(opts) || Object.keys(opts).some((key) => key !== 'topic')
    if (other) throw CeroError.INVALID('nearby takes { topic }')
    checkTopic(opts.topic)
    if (!on) await this.bluetooth.stop()
    await this.bluetooth.setTopic(this._topic(opts.topic ?? this.options.bluetooth.topic))
    if (on) await this.bluetooth.start()
  }

  async suspend() {
    const { onerror } = this.options
    await this.bluetooth?.suspend().catch(onerror)
    await this.network.suspend().catch(onerror)
    await this.storage.suspend().catch(onerror)
  }

  async resume() {
    const { onerror } = this.options
    await this.storage.resume().catch(onerror)
    await this.network.resume().catch(onerror)
    await this.bluetooth?.resume().catch(onerror)
  }

  async _close() {
    const { files, bluetooth, mailbox, network, storage } = this
    const steps = {
      files,
      Bluetooth: bluetooth,
      'the mailbox': mailbox,
      'the network': network,
      storage
    }
    for (const [name, part] of Object.entries(steps)) {
      await overdue(part?.close(), WAITS.close, 'closing ' + name, this.options.onerror)
    }
  }

  static async peek(dir, spec, { storageKey } = {}) {
    const { storage, local } = new Device(dir, spec, { storageKey })
    const held = await Device.lock(dir)
    try {
      await Device.settle(dir)
      await storage.ready()
      const { data: kept } = await get(local.keypair)
      if ((await get(local.joins, ME)).data || kept?.setup === 'link') return 'linking'
      if (kept?.setup === 'recover') return 'recovering'
      return (await get(local.device)).data ? 'ready' : null
    } finally {
      await storage.close()
      await held.close()
    }
  }

  static keyPair(secretKey) {
    return { publicKey: secretKey.subarray(32), secretKey }
  }

  static normalize({ device, proof, publicKey: identity, encryptionKey }) {
    return { ...Device.keyPair(device.secretKey), proof, identity, encryptionKey }
  }

  static identity({ secretKey, identity: publicKey, encryptionKey, proof }, seed = null) {
    const device = Device.keyPair(secretKey)
    return new Identity({ publicKey, encryptionKey, device, proof, seed })
  }
}

function refs(ctx, store) {
  const ref = ([name, { kind }]) => [name, { ctx, name, store, kind }]
  return Object.fromEntries(Object.entries(store.refs).map(ref))
}

function fileOf(coreKey, { blockOffset, blockLength, byteOffset, byteLength }, type) {
  return [b4a.toHex(coreKey), blockOffset, blockLength, byteOffset, byteLength, type].join('/')
}

function box(ref) {
  return {
    list: async () => (await get(ref)).data.map(unpack),
    get: async (id) => unpack((await get(ref, id)).data),
    put: (mail) => put(ref, pack(mail)),
    del: (id) => del(ref, id)
  }
}

function pack({ mirrors = [], keep = true, ...mail }) {
  return { ...mail, mirrors: b4a.concat(mirrors), erase: !keep }
}

function unpack(row) {
  if (!row) return null
  const { mirrors, erase, ...mail } = row
  const keys = []
  for (let i = 0; i < (mirrors?.byteLength ?? 0); i += 32) keys.push(mirrors.subarray(i, i + 32))
  return { ...mail, mirrors: keys, keep: !erase }
}

function exists(at) {
  return fsp.stat(at).then(Boolean, () => false)
}

async function durable(at) {
  for (const entry of await fsp.readdir(at, { withFileTypes: true })) {
    const inside = path.join(at, entry.name)
    if (entry.isDirectory()) await durable(inside)
    else if (entry.isFile()) await sync(inside, false)
  }
  await sync(at, true)
}

async function sync(at, folder) {
  const handle = await fsp.open(at, 'r').catch((err) => {
    if (!folder) throw err
  })
  if (handle) await handle.sync().finally(() => handle.close())
}

function rm(at) {
  return fsp.rm(at, { recursive: true, force: true })
}

function checkTopic(topic) {
  if (topic === undefined || (typeof topic === 'string' && topic)) return
  throw CeroError.INVALID('topic is a non-empty string')
}

export { Device, refs, fileOf, box }
