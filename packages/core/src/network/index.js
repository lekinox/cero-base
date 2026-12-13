import NoiseSecretStream from '@hyperswarm/secret-stream'
import Autobee from 'autobee'
import BlindPeering from 'blind-peering'
import ProtomuxWakeup from 'protomux-wakeup'
import ReadyResource from 'ready-resource'
import safetyCatch from 'safety-catch'
import { hash } from 'hypercore-crypto'
import HyperDHT from 'hyperdht'
import Replicator from 'hyperjoin'
import b4a from 'b4a'

import { CeroError } from '../lib/errors.js'
import { toKey } from '../lib/keys.js'
import { capped, inTurn } from '../lib/wait.js'
import { guard } from './purge.js'

const SILENT_TIMEOUT = 3000
const RELOOKUPS = [1000, 5000, 20000, 60000]
const DIALED = 30
const REDIAL = 1000

let lastStamp = 0
function stamp() {
  lastStamp = Math.max(Date.now(), lastStamp + 1)
  return lastStamp
}

/** @type {(topic: Uint8Array, channel: string | null) => Uint8Array} */
export function channelTopic(topic, channel) {
  return channel ? hash([topic, b4a.from(channel)]) : topic
}

/**
 * Run a close step; a failure goes to safety-catch, never to the caller.
 *
 * @param {() => unknown} step
 * @returns {Promise<void>}
 */
async function closeQuiet(step) {
  try {
    await step()
  } catch (err) {
    safetyCatch(err)
  }
}

/**
 * @typedef {object} Session  The hyperjoin session a topic has, as far as cero uses it.
 * @property {'inactive' | 'pinned' | 'autostarted' | 'discovering' | 'destroyed'} state
 * @property {boolean} active
 * @property {number} priority
 * @property {Promise<void> | null} closing
 * @property {{ refresh(): void, flush(): Promise<void>, stats: { errors: number, refresh: number } } | null} discovery
 * @property {() => void} pin
 * @property {() => void} unpin
 * @property {() => void} discover
 * @property {() => Promise<void>} flush
 * @property {() => Promise<void>} destroy
 * @property {(event: string, listener: (session: Session) => void) => void} on
 */

/**
 * Handle for one topic membership on a {@link Network}: a view on the session the topic has,
 * shared by every join of it. Pinned, it announces and looks up until released; in the
 * rotation, it announces while it holds a slot, ranked by its last touch.
 */
class Discovery {
  /**
   * @param {import('./index.js').Network} network  Owning network.
   * @param {import('./index.js').Entry} entry  The topic's session, shared by every join of it.
   * @param {boolean} pin
   */
  constructor(network, entry, pin) {
    this.network = network
    /** @private */
    this.entry = entry
    /** @private */
    this._pinned = false
    /** @private */
    this._destroyed = false
    this._pin(pin)
    this._rank(stamp())
  }

  /** @returns {Session} */
  get session() {
    return this.entry.session
  }
  /** @returns {'inactive' | 'pinned' | 'autostarted' | 'discovering' | 'destroyed'} */
  get state() {
    return this.session.state
  }
  /** @returns {boolean} Whether the topic announces or looks up right now. */
  get active() {
    return this.session.active
  }
  /** @returns {boolean} */
  get destroyed() {
    return this._destroyed
  }

  /**
   * Pin the topic and look up now: it announces and looks up until `deactivate()`, outside the
   * rotation's budget.
   *
   * @returns {Promise<void>}
   */
  async activate() {
    if (this._destroyed) throw CeroError.DESTROYED('Discovery')
    this._pin(true)
    this.session.discover()
    await this.network._rotate().ready
  }

  /**
   * Unpin the topic: the rotation decides, by its last touch.
   *
   * @returns {Promise<void>}
   */
  async deactivate() {
    if (this._destroyed) throw CeroError.DESTROYED('Discovery')
    this._pin(false)
    await this.network._rotating
  }

  /** The topic was just used: it ranks first, and announces from now until `idle` ms after its last use, slot or not. */
  touch() {
    this._rank(stamp())
    this.network._use(this.entry)
  }

  /**
   * The devices that held the topic before, by their network keys: each is dialed by its key whenever the
   * topic is on the network, whether it announces the topic or not.
   *
   * @param {Uint8Array[]} keys
   */
  know(keys) {
    this.entry.known = keys
    this.network._dial(this.entry)
  }

  /** Rank the topic last: it keeps a slot only while one is spare. */
  release() {
    this._rank(0)
  }

  /**
   * Wait for the current announce or lookup to settle.
   *
   * @returns {Promise<void>}
   */
  async flush() {
    if (this._destroyed) return
    await this.network._listening
    await this.network._rotating
    await this.session.flush()
  }

  /**
   * Leave the topic, once every join of it has. Idempotent.
   *
   * @returns {Promise<void>}
   */
  async destroy() {
    if (this._destroyed) return
    this._destroyed = true
    this._pin(false)
    await this.network._leave(this)
  }

  /** @private */
  _pin(pinned) {
    if (pinned === this._pinned) return
    this._pinned = pinned
    this.entry.pins += pinned ? 1 : -1
    this.network._apply(this.entry)
  }

  /** @private */
  _rank(priority) {
    this.session.priority = priority
    if (!this.active || (priority === 0 && this.state === 'autostarted')) this.network._rotate()
  }
}

/**
 * @typedef {object} NetworkOpts
 * @property {Array<{ host: string, port: number }>} [bootstrap]    Custom DHT bootstrap nodes.
 * @property {(remotePublicKey: Uint8Array, payload: unknown) => boolean} [firewall]  Incoming-connection filter.
 * @property {Array<string | Uint8Array>} [relayThrough]           Blind relay public keys; a connection goes through one only when a direct one fails or this device sits behind a randomizing NAT.
 * @property {string} [channel]                                     Optional network-isolation label; only same-channel peers meet.
 * @property {import('corestore')} store                            Corestore; every connection replicates it, so every core it holds rides every peer.
 * @property {Array<string | Uint8Array>} [mirrors]                Blind-peer public keys; each attached database/blob core is mirrored through them for offline sync.
 * @property {(err: Error) => void} [onerror]                      Background-task error handler.
 * @property {{ active?: number, idle?: number, known?: number, connections?: number }} [presence]  The budget for topics in the rotation: how many announce at once besides the ones in use, and the ms a topic keeps announcing after its last use, or keeps a slot. `known` is how many devices a database remembers to dial by their keys, 0 for none. `connections` is how many connections the network keeps at once: a device that dials in past it is told to try later.
 *
 * @typedef {object} Entry  One replicator session per topic, shared by every join of it.
 * @property {string} id
 * @property {Session} session
 * @property {import('corestore')} store  The store session the replicator session lives on.
 * @property {number} refs  Joins holding the topic.
 * @property {number} pins  Joins pinning it.
 * @property {number} used  When it was last touched.
 * @property {ReturnType<typeof setTimeout> | null} held  Set while a touch keeps it announcing.
 * @property {Uint8Array[]} known  Network keys of devices that held the topic before.
 * @property {number} dialed  When they were last dialed.
 * @property {number} errors  Discovery failures already observed.
 * @property {number} failedAt  Successful queries at the last failure, or -1 before any failure.
 */

/**
 * Peer discovery and connections on hyperjoin, plus a shared wakeup channel. Every connection,
 * the replicator's or injected, replicates the store.
 */
export class Network extends ReadyResource {
  /** @param {NetworkOpts} opts */
  constructor({
    bootstrap,
    firewall,
    relayThrough,
    channel,
    store,
    mirrors,
    presence,
    onerror = (err) => console.error(err)
  } = {}) {
    super()
    if (!store) throw CeroError.REQUIRED('store')
    guard(store)
    this.bootstrap = bootstrap || null
    this.firewall = firewall || null
    this.relayThrough = relayThrough?.map(toKey) || null
    this.channel = channel || null
    /** @private */
    this._channelBuf = channel ? b4a.from(channel) : null
    /** @type {import('corestore')} */
    this.store = store
    /** @type {Uint8Array[]} */
    this.mirrors = (mirrors || []).map(toKey)
    /** @type {{ active: number, idle: number, known: number, connections: number }} */
    this.presence = { active: 8, idle: 30_000, known: 8, connections: 40 }
    for (const name in presence) {
      if (presence[name] !== undefined) this.presence[name] = presence[name]
    }

    /** @private */
    this._replicator = null
    /** @private */
    this._dht = null
    /** @type {import('protomux-wakeup')} */
    this.wakeup = new ProtomuxWakeup()
    /** @private @type {Map<string, Entry>} */
    this._sessions = new Map()
    /** @private @type {Set<Discovery>} */
    this._discoveries = new Set()
    /** @private */
    this._injected = new Set()
    /** @private */
    this._blindPeering = null
    /** @private */
    this._peeringClosed = false
    /** @private */
    this._listening = null
    /** @private */
    this._rotating = null
    /** @private */
    this._pending = null
    /** @private @type {Set<Entry>} */
    this._active = new Set()
    /** @private */
    this._resuming = null
    /** @private */
    this._relookup = null
    /** @private */
    this._onerror = onerror
  }

  /** @returns {import('hyperjoin') | null} The underlying hyperjoin replicator, or null before ready / after close. */
  get replicator() {
    return this._replicator
  }
  /** @returns {import('hyperdht') | null} The DHT the replicator and the mirrors share. */
  get dht() {
    return this._dht
  }
  /** @returns {Map<string, object>} Known peers keyed by public-key hex. */
  get peers() {
    return this._replicator ? this._replicator.peers : new Map()
  }
  /** @returns {Set<import('@hyperswarm/secret-stream')>} Live connection streams — the replicator's and injected. */
  get connections() {
    const streams = new Set(this._injected)
    if (this._replicator) {
      for (const connection of this._replicator.connections) streams.add(connection.stream)
    }
    return streams
  }
  /** @returns {boolean} */
  get suspended() {
    return this._replicator?.suspended === true
  }

  /** @private */
  async _open() {
    const dht = new HyperDHT({
      bootstrap: this.bootstrap,
      adaptiveTimeout: { min: 150, max: 1000 }
    })
    this._dht = dht
    const options = {
      dht,
      slots: this.presence.active,
      minActiveTime: this.presence.idle,
      maxConnections: this.presence.connections,
      minConnections: Math.min(DIALED, this.presence.connections),
      gcIdleTime: Infinity,
      jitter: 0
    }
    if (this.firewall) options.firewall = this.firewall
    if (this.relayThrough) options.relayThrough = this.relayThrough
    const replicator = new Replicator(this.store, options)
    this._replicator = replicator
    dht.on('network-update', () => {
      if (!dht.online) return
      this._reconnect(true)
      setTimeout(() => this.closing || replicator.server.refresh(), 0)
    })
    replicator.on('connected', ({ stream, info }) => {
      if (this.closing || this.closed) return stream.destroy()
      const seen = stream.rawStream.bytesReceived
      const timer = setTimeout(() => {
        if (stream.rawStream.bytesReceived === seen) stream.destroy()
      }, SILENT_TIMEOUT)
      timer.unref()
      stream.once('close', () => clearTimeout(timer))
      this.wakeup.addStream(stream)
      this.emit('connection', stream, info)
    })
    await replicator.ready()
    this._listening = replicator.flush()
    if (this.mirrors.length) this.peering()
  }

  /** @private */
  async _close() {
    clearTimeout(this._relookup)
    for (const conn of [...this._injected]) {
      try {
        conn.destroy()
      } catch (err) {
        safetyCatch(err)
      }
    }
    this._injected.clear()

    for (const discovery of [...this._discoveries]) discovery.destroy().catch(safetyCatch)

    const replicator = this._replicator
    this._replicator = null
    if (replicator) await capped(replicator.close().catch(safetyCatch), 750)
    const dht = this._dht
    this._dht = null
    if (dht) await dht.destroy().catch(safetyCatch)

    await closeQuiet(() => this._blindPeering?.close())
    this._blindPeering = null
    await closeQuiet(() => this.wakeup?.destroy())
  }

  /**
   * Feed an externally-established connection — a Bluetooth L2CAP channel, a serial link, an
   * in-process pair, any duplex — into the network.
   *
   * @param {import('streamx').Duplex} stream  Duplex transport, or a ready NoiseSecretStream.
   * @param {{ isInitiator?: boolean }} [opts]  Which side initiates the noise handshake (raw duplexes only).
   * @returns {import('@hyperswarm/secret-stream')} The encrypted connection stream.
   */
  inject(stream, { isInitiator } = {}) {
    if (this.closing || this.closed) throw CeroError.CLOSED('Network')
    if (!stream) throw CeroError.REQUIRED('stream')
    const keyPair = this._replicator?.keyPair ?? undefined
    const conn =
      stream.noiseStream === stream
        ? stream
        : new NoiseSecretStream(isInitiator === true, stream, keyPair ? { keyPair } : undefined)
    this._injected.add(conn)
    conn.on('close', () => this._injected.delete(conn))
    conn.on('error', safetyCatch)
    this.store.replicate(conn)
    this.wakeup.addStream(conn)
    this.emit('connection', conn, { injected: true })
    return conn
  }

  /**
   * Stop mirroring, before the databases close: blind peering reads storage for every database it
   * mirrors, so once it is closed none of its work outlives storage. `peering()` throws CLOSED
   * after it; closing the network does it too.
   *
   * @returns {Promise<void>}
   */
  async closePeering() {
    this._peeringClosed = true
    await this._blindPeering?.close()
  }

  /**
   * The blind-peering client, built on first use: a mailbox post names mirrors this network
   * may not have been given.
   *
   * @returns {import('blind-peering')}
   */
  peering() {
    if (this.closing || this.closed || this._peeringClosed) throw CeroError.CLOSED('Network')
    this._blindPeering ??= new BlindPeering(this._dht, this.store, {
      wakeup: this.wakeup,
      skipConnectionMetadata: true
    })
    return this._blindPeering
  }

  /**
   * Wait for pending DHT announces, lookups and dials to settle, bounded by timeout.
   *
   * @param {{ timeout?: number }} [opts]
   * @returns {Promise<void>}
   */
  async flush({ timeout = 500 } = {}) {
    if (!this._replicator) return
    const pass = this._rotate()
    pass.flushed ??= pass.ready.then(() => this._replicator?.flush())
    await capped(pass.flushed, timeout)
  }

  /**
   * Pause the network — keeps state, drops sockets. Idempotent.
   *
   * @returns {Promise<void>}
   */
  async suspend() {
    if (this.closing || this.closed) return
    await this._blindPeering?.suspend()
    await this._replicator?.suspend()
    await this._dht?.suspend()
    clearTimeout(this._relookup)
    this._relookup = null
  }

  /**
   * Resume a suspended network. Idempotent.
   *
   * @returns {Promise<void>}
   */
  async resume() {
    if (this.closing || this.closed || !this.suspended) return
    this._resuming = (async () => {
      await this._dht.resume()
      const leaving = []
      for (const session of this._replicator.sessions.values()) {
        if (session.closing) leaving.push(session.closing)
      }
      await Promise.all(leaving)
      await this._replicator.resume()
    })()
    try {
      await this._resuming
    } finally {
      this._resuming = null
    }
    await this._blindPeering?.resume()
    this._reconnect(false)
    this.emit('resume')
  }

  /** @private */
  _reconnect(refresh) {
    for (const entry of this._active) {
      this._dial(entry)
      this._watch(entry, refresh).catch(safetyCatch)
    }
  }

  /**
   * Join a 32-byte topic and return a Discovery handle. Pinned by default: it announces and
   * looks up now; `pin: false` leaves it to the rotation.
   *
   * @param {Uint8Array} topic
   * @param {{ pin?: boolean }} [opts]
   * @returns {Discovery}
   */
  join(topic, { pin = true } = {}) {
    if (this.closing || this.closed) throw CeroError.CLOSED('Network')
    if (!this._replicator) throw CeroError.NOT_READY('Network', 'network')
    if (!b4a.isBuffer(topic) || topic.length !== 32) {
      throw CeroError.INVALID('topic must be a 32-byte buffer')
    }

    const key = this._channelBuf ? hash([topic, this._channelBuf]) : topic
    const id = b4a.toHex(key)
    let entry = this._sessions.get(id)
    if (!entry) {
      const store = this.store.session()
      const session = this._replicator.join(store, key, { deferSwarming: false })
      entry = {
        id,
        session,
        store,
        refs: 0,
        pins: 0,
        used: 0,
        held: null,
        known: [],
        dialed: 0,
        errors: 0,
        failedAt: -1
      }
      session.on('activate', () => {
        this._active.add(entry)
        this._dial(entry)
      })
      session.on('deactivate', () => this._active.delete(entry))
      this._sessions.set(id, entry)
    }
    entry.refs++
    const discovery = new Discovery(this, entry, pin)
    this._discoveries.add(discovery)
    return discovery
  }

  /**
   * Where a topic stands on this network.
   *
   * @param {Uint8Array} topic
   * @returns {'inactive' | 'pinned' | 'autostarted' | 'discovering' | null} Its session's state, null when not joined.
   */
  state(topic) {
    const key = this._channelBuf ? hash([topic, this._channelBuf]) : topic
    return this._sessions.get(b4a.toHex(key))?.session.state ?? null
  }

  /**
   * Whether `store` replicates on this network's connections: the network's store or a session of it.
   *
   * @param {import('corestore')} store
   * @returns {boolean}
   */
  replicates(store) {
    return (store.root || store) === (this.store.root || this.store)
  }

  /**
   * A room and its push notifications must go to the same two mirrors.
   * @param {Uint8Array} key
   * @returns {Uint8Array[]}
   */
  mirrorsFor(key) {
    if (this.mirrors.length <= 2) return this.mirrors.slice()
    return BlindPeering.pick(
      key,
      this.mirrors.map((key) => ({ key })),
      2
    )
  }

  /**
   * Keep a core or an autobee on the mirrors, so it stays reachable while its writers are
   * offline. It rides the connections already, from the store; a mirror drops it once it closes.
   *
   * @param {import('hypercore') | import('autobee')} core
   * @returns {void}
   */
  attach(core) {
    if (!core) throw CeroError.REQUIRED('core')
    const peering = this._blindPeering
    if (!peering || !this.mirrors.length) return
    core.ready().then(() => {
      if (peering.closing || core.closing) return
      const mirrors = this.mirrorsFor(core.key)
      if (!Autobee.isAutobee(core)) return peering.addCoreBackground(core, mirrors)
      peering.addAutobeeBackground(core, mirrors)
      // A new room has no trusted head yet. Keep its bootstrap and local views reachable.
      const opts = { referrer: core.key }
      peering.addCoreBackground(core.bootstrap, mirrors, opts)
      const views = core.views().map(({ key }) => this.store.get({ key }))
      for (const view of views) peering.addCoreBackground(view, mirrors, opts)
      core.once('close', () => {
        for (const view of views) view.close().catch(safetyCatch)
      })
    }, this._onerror)
  }

  /** @private */
  async _leave(discovery) {
    this._discoveries.delete(discovery)
    const { entry } = discovery
    if (--entry.refs > 0) return
    await this._resuming?.catch(safetyCatch)
    if (entry.refs > 0 || this._sessions.get(entry.id) !== entry) return
    this._sessions.delete(entry.id)
    this._active.delete(entry)
    clearTimeout(entry.held)
    entry.held = null
    await closeQuiet(async () => {
      await entry.session.destroy()
      await entry.store.close()
    })
  }

  /** @private */
  _use(entry) {
    entry.used = Date.now()
    if (entry.held === null) {
      this._hold(entry, this.presence.idle)
      this._apply(entry)
    }
    if (entry.used - entry.dialed >= REDIAL) this._dial(entry)
  }

  /** @private */
  _hold(entry, ms) {
    entry.held = setTimeout(() => {
      const left = entry.used + this.presence.idle - Date.now()
      if (left > 0) {
        this._hold(entry, left)
      } else {
        entry.held = null
        this._apply(entry)
      }
    }, ms)
    entry.held.unref()
  }

  /** @private */
  _apply(entry) {
    const pinned = entry.pins > 0 || entry.held !== null
    if (pinned === (entry.session.state === 'pinned')) return
    if (pinned) entry.session.pin()
    else entry.session.unpin()
    this._rotate()
  }

  /** @private */
  _dial(entry) {
    const dialer = this._replicator?.dialer
    if (!dialer || !entry.session.active || !entry.known.length) return
    const now = Date.now()
    entry.dialed = now
    for (const publicKey of entry.known) dialer.seen({ publicKey }, entry.session.topic, now, true)
  }

  /** @private */
  _rotate() {
    if (this._pending) return this._pending
    // Share a pass until Hyperjoin starts it. Changes during the pass queue one more.
    this._rotating = inTurn(this._rotating, async () => {
      this._pending = null
      if (!this._replicator || this.closing) return
      await this._replicator.refresh().catch(safetyCatch)
      for (const entry of this._active) this._watch(entry).catch(safetyCatch)
    })
    this._pending = { ready: this._rotating, flushed: null }
    return this._pending
  }

  /** @private */
  async _watch(entry, refresh = false, attempt = 0) {
    const { discovery } = entry.session
    if (!discovery || this.suspended || this.closing) return
    if (refresh) discovery.refresh()
    await discovery.flush()
    if (this.suspended || this.closing || !this._active.has(entry)) return
    const { stats } = discovery
    if (stats.errors === entry.errors) return
    entry.errors = stats.errors
    entry.failedAt = stats.refresh
    if (this._relookup === null) this._retry(attempt)
  }

  /** @private */
  _retry(attempt) {
    this._relookup = setTimeout(() => {
      this._relookup = null
      const next = Math.min(attempt + 1, RELOOKUPS.length - 1)
      for (const entry of this._active) {
        // A successful query since the failure has already recovered this topic.
        if (entry.failedAt === entry.session.discovery?.stats.refresh) {
          this._watch(entry, true, next).catch(safetyCatch)
        }
      }
    }, RELOOKUPS[attempt])
    this._relookup.unref()
  }
}
