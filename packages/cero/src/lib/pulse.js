import Client from 'hypertracker/client'
import ReadyResource from 'ready-resource'
import crypto from 'hypercore-crypto'
import c from 'compact-encoding'
import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import { CeroError } from '@cero-base/core'
import { sameBytes } from '@cero-base/core/utils'
import { epochEntries } from '@cero-base/core/database/encryption'
import { get, set, del } from '../operators/crud.js'
import { open } from '../operators/open.js'
import { close } from '../operators/close.js'
import { activate } from '../operators/activate.js'
import {
  PULSE_NAMESPACE,
  STATUS,
  PULSE_SYNCS_AT_ONCE,
  PULSE_LANDING_WAIT,
  PULSE_SAVE_PACE,
  PULSE_TELL_PACE,
  PULSE_DIRECT,
  PULSE_UNSURE,
  PULSE_REPLAYED
} from './constants.js'

const [NS] = crypto.namespace(PULSE_NAMESPACE, 1)

async function follow(me, key, { wait = PULSE_LANDING_WAIT } = {}) {
  if (!me.local.pulses) throw CeroError.INVALID('pulse not in the spec')
  const server = decode(key)
  if (me.closing) return null
  const following = new Pulse(me, server, wait)
  await following.ready()
  return following
}

class Pulse extends ReadyResource {
  constructor(me, server, wait) {
    super()
    this.me = me
    this.wait = wait
    this._tracks = new Map()
    this._byKey = new Map()
    this._changes = null
    this.client = new Client(server, { dht: me.device.network.dht })
    this._early = new Set()
    this._syncing = new Set()
    this._queue = new Set()
    this._unsure = new Set()
    this._replays = new Set()
    this._lengths = new Map()
    this.connection = 0
    this._began = 0
    this._report = (err) => {
      if (this.closing || me.closing) return
      try {
        me.device.options.onerror(err)
      } catch {}
    }
  }

  _open() {
    const { me, client } = this
    me.device.pulse = this
    client.on('connect', () => this._connected())
    client.on('announce', ({ publicKey, bumped }) => this._noticed(publicKey, bumped))
    client.connect()
    this._list().catch(this._report)
    const types = Object.keys(me.shared.spec.handles ?? {})
    this.heard = types.map((type) => me.shared.each(type, (ctx) => this._hear(ctx)))
  }

  _hear(ctx) {
    const onApply = ({ writerKey, length }) => this.applied(ctx, writerKey, length)
    ctx.database.on('apply', onApply)
    return () => ctx.database.off('apply', onApply)
  }

  async _close() {
    this.me.device.pulse = null
    this._changes?.destroy()
    for (const off of this.heard) off()
    this.client.close().catch(() => {})
    await Promise.all([...this._tracks.values()].map((track) => this._end(track)))
  }

  suspend() {
    return this.client.suspend()
  }

  resume() {
    this.client.resume()
  }

  get _live() {
    const { client } = this
    return !client.connecting && !client.suspended && !!client.channel?.opened
  }

  async _list() {
    const { me } = this
    await me.opening
    if (this.closing || me.closing) return
    this._changes = me.database.changes(me.handles.name, { status: STATUS.IN })
    for await (const { changes, reset } of this._changes) {
      // A rebuilt view starts from scratch and cannot say which old rooms disappeared.
      if (reset && this._tracks.size) {
        const present = new Set(changes.map(({ next }) => next.id))
        const gone = [...this._tracks.keys()].filter((id) => !present.has(id))
        for (const id of gone) await this._drop(id).catch(this._report)
      }
      for (const { prev, next } of changes) {
        if (this.closing) return
        await (next ? this._add(next) : this._drop(prev.id)).catch(this._report)
      }
    }
  }

  async _add(row) {
    const { id, type } = row
    const known = this._tracks.get(id)
    if (known) return this._rotate(known, row)
    const { data } = await get(this.me.local.pulses, id)
    const keys = keysOf(row)
    const since = data?.since ?? Date.now()
    const kept = { heard: data?.heard ?? 0, told: data?.told ?? 0, owed: !!data?.owed }
    const epoch = data?.epoch ?? keys.secrets.length - 1
    const times = { since, due: since, seen: since, shown: kept.heard, prior: kept.told }
    const state = { landed: null, timer: null, stale: false, saved: Promise.resolve() }
    const window = { on: 0, sent: 0, check: 0, pace: null, again: false, last: 0 }
    const track = { id, type, ...keys, epoch, ...kept, ...times, ...state, ...window }
    this._tracks.set(id, track)
    this._byKey.set(hex(track), track)
    const early = this._early.delete(id)
    if (early) track.owed = true
    if (!data || early) this._save(track)
    const age = Date.now() - track.told
    if (age >= 0 && age < PULSE_UNSURE) this._unsure.add(id)
    if (this._live) this._greet(track)
  }

  async _drop(id) {
    const track = this._tracks.get(id)
    if (!this._tracks.delete(id)) return
    this._byKey.delete(hex(track))
    this._lengths.delete(id)
    this._queue.delete(track)
    this._replays.delete(track)
    this._unsure.delete(id)
    if (this._live) this.client.unsubscribe(track.keyPair.publicKey)
    await this._end(track)
    await del(this.me.local.pulses, id)
  }

  _rotate(track, row) {
    if (sameBytes(track.epochs, row.epochs)) return
    const old = track.keyPair.publicKey
    this._byKey.delete(hex(track))
    Object.assign(track, keysOf(row))
    this._byKey.set(hex(track), track)
    if (!this._live || b4a.equals(old, track.keyPair.publicKey)) return
    this.client.unsubscribe(old)
    this._greet(track)
  }

  _connected() {
    const on = ++this.connection
    this._began = Date.now()
    this._replays.clear()
    this.client.cork()
    for (const track of this._tracks.values()) this._greet(track)
    this._unsure.clear()
    this.client.uncork()
    this.client.connection.once('close', () => {
      const since = Date.now() - PULSE_UNSURE
      for (const track of this._tracks.values()) {
        if (track.on === on && track.sent > since) this._unsure.add(track.id)
      }
    })
  }

  _greet(track) {
    const newest = track.secrets.length - 1
    this.client.subscribe(track.keyPair.publicKey, { since: track.since + 1 })
    track.prior = track.told
    const retired = track.epoch < newest
    for (; track.epoch < newest; track.epoch++) {
      const secret = track.secrets[track.epoch]
      if (secret) this.client.announce(keyPairOf(secret), { bump: time(track) })
    }
    if (retired && track.told) track.owed = true
    if (track.owed) {
      this._tell(track)
      track.check = this.connection
    } else if (this._unsure.delete(track.id)) {
      this.client.announce(track.keyPair, { bump: track.told })
    } else if (retired) {
      this._save(track)
    }
  }

  applied(ctx, writerKey, length) {
    const lengths = this._lengths.get(ctx.id) ?? this._lengths.set(ctx.id, new Map()).get(ctx.id)
    const writer = b4a.toHex(writerKey)
    if (length <= (lengths.get(writer) ?? 0)) return
    lengths.set(writer, length)
    const track = this._tracks.get(ctx.id)
    const own = ctx.database.writerKey
    if (own && b4a.equals(writerKey, own)) return this._wrote(ctx.id, track)
    if (!track) return
    Object.assign(track, { heard: Date.now(), since: Math.max(track.since, track.due) })
    track.landed?.()
    this._keep(track)
  }

  _wrote(id, track) {
    if (!track) return this._early.add(id)
    track.last = Date.now()
    if (!this._live) return this._owe(track)
    if (track.pace) track.again = true
    else this._paced(track)
  }

  _paced(track, at) {
    this._tell(track, at)
    track.pace = setTimeout(() => {
      track.pace = null
      if (!track.again || this._tracks.get(track.id) !== track) return
      track.again = false
      if (this._live) this._paced(track, track.last)
      else this._owe(track)
    }, PULSE_TELL_PACE)
  }

  _owe(track) {
    if (!track.owed) this._save(Object.assign(track, { owed: true }))
  }

  _tell(track, at) {
    const told = { told: time(track, at), on: this.connection, sent: Date.now(), owed: false }
    Object.assign(track, told)
    this.client.announce(track.keyPair, { bump: track.told })
    this._save(track)
  }

  _noticed(publicKey, bumped) {
    const track = this._byKey.get(b4a.toHex(publicKey))
    if (!track) return
    track.seen = Math.max(track.seen, bumped)
    const first = track.check === this.connection
    track.check = 0
    if (first && bumped >= track.told && this._live) this._tell(track)
    if (bumped === track.prior) return
    if (bumped === track.told && this._live) this._tell(track)
    const recent = Date.now() - track.heard < PULSE_DIRECT
    const direct = recent && (bumped <= track.heard || this.me.shared.byId(track.id))
    if (track.due <= track.since && direct) {
      track.since = Math.max(track.since, bumped)
      return this._keep(track)
    }
    if (bumped <= track.since) return
    track.due = Math.max(track.due, bumped)
    this._queue.add(track)
    if (bumped < this._began && !this._admit(track)) return
    this._pump()
  }

  _admit(track) {
    const replays = this._replays
    if (replays.has(track)) return true
    if (replays.size < PULSE_REPLAYED) {
      replays.add(track)
      return true
    }
    let oldest = track
    for (const other of replays) {
      const waiting = other.due > other.since && !this._syncing.has(other)
      if (waiting && other.due < oldest.due) oldest = other
    }
    oldest.since = Math.max(oldest.since, oldest.due)
    this._keep(oldest)
    if (oldest === track) return false
    replays.delete(oldest)
    replays.add(track)
    return true
  }

  _pump() {
    while (this._syncing.size < PULSE_SYNCS_AT_ONCE && !this.closing) {
      const next = this._pick()
      if (!next) return
      this._sync(next)
    }
  }

  _pick() {
    let next = null
    for (const track of this._queue) {
      if (track.due <= track.since) this._queue.delete(track)
      else if (!this._syncing.has(track) && (!next || track.due > next.due)) next = track
    }
    return next
  }

  async _sync(track) {
    const { due } = track
    this._syncing.add(track)
    try {
      const ctx = await open(this.me[track.type], { id: track.id })
      try {
        await activate(ctx)
        if (!this.closing && this._tracks.get(track.id) === track) await this._landing(track)
      } finally {
        await close(ctx)
      }
    } catch (err) {
      if (this._tracks.get(track.id) === track && err.code !== 'UNKNOWN') this._report(err)
    }
    track.since = Math.max(track.since, due)
    this._syncing.delete(track)
    if (this._tracks.get(track.id) === track) this._keep(track)
    this._pump()
  }

  async _landing(track) {
    const { promise, resolve } = Promise.withResolvers()
    const timer = setTimeout(resolve, this.wait)
    track.landed = resolve
    await promise
    clearTimeout(timer)
    track.landed = null
  }

  _keep(track) {
    if (track.timer) {
      track.stale = true
      return
    }
    this._save(track)
    track.timer = setTimeout(() => {
      track.timer = null
      if (track.stale) this._keep(track)
    }, PULSE_SAVE_PACE)
  }

  _save(track) {
    track.stale = false
    const { id, heard, told, owed, since, epoch } = track
    const row = { id, heard, told, owed, since, epoch }
    const moved = heard > track.shown
    track.shown = heard
    const tell = () => moved && this.me.emit('pulse', id, heard)
    const saving = track.saved.then(() => set(this.me.local.pulses, row))
    track.saved = saving.then(tell).catch(this._report)
  }

  async _end(track) {
    clearTimeout(track.timer)
    clearTimeout(track.pace)
    track.timer = null
    if (track.stale) this._save(track)
    track.landed?.()
    await track.saved
  }
}

function hex(track) {
  return b4a.toHex(track.keyPair.publicKey)
}

function time(track, at = Date.now()) {
  return Math.max(at, track.seen + 1)
}

function keysOf({ epochs = null, encryptionKey }) {
  const secrets = [encryptionKey]
  for (const { epoch, entropy } of epochs ? c.decode(epochEntries, epochs) : []) {
    if (epoch > 0) secrets[epoch] = entropy
  }
  return { epochs, secrets, keyPair: keyPairOf(secrets.at(-1)) }
}

function keyPairOf(secret) {
  return crypto.keyPair(crypto.hash([NS, secret]))
}

function decode(key) {
  try {
    return hid.decode(key)
  } catch {
    throw CeroError.INVALID('not a pulse key')
  }
}

export { follow }
