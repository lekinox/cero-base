import ReadyResource from 'ready-resource'
import safetyCatch from 'safety-catch'
import crypto from 'hypercore-crypto'
import b4a from 'b4a'

import { CeroError } from '../lib/errors.js'
import { keyedTurn } from '../lib/ids.js'
import { purge } from '../network/purge.js'

const NS = b4a.from('cero/mailbox')
// a read holds its slot until its message was handled, `timeout` at most to open it and as long
// again to handle it: a peer announcing keys nobody serves holds PER_PEER of the READS at
// most, however often it reconnects, and the peers take their turns, so mail from the others
// reads in the slots left
const READS = 16
const PER_PEER = 4
// a connection's keys waiting: what a mirror announces of one address at once. Past it a sender's
// posts are asked to announce again once its queue is empty; a mirror answers no such lookup
const QUEUED = 32
// a handled id is remembered this long, so a mirror announcing it again hands nothing over.
// Nothing bounds how long a mirror holds a core: one it announces after this is handed over again
const HANDLED_FOR = 30 * 24 * 60 * 60 * 1000
// a ceiling far above use, past which the oldest handled id goes
const HANDLED = 65536
// no row this code wrote is older: a `handled` before it, or ahead of now, is no time
const EPOCH = Date.UTC(2026, 0)
const EMPTY = b4a.alloc(0)

// per store, the cores being read or erased: a core opened while its purge runs reads a header
// half deleted and throws where no caller can catch it, so the two never overlap
const using = new WeakMap()
const peerHex = new WeakMap()
const kpCache = new WeakMap()

/**
 * The keypair behind the address a secret owns.
 *
 * @param {Uint8Array} secret
 * @returns {{ publicKey: Uint8Array, secretKey: Uint8Array }}
 */
export function keyPair(secret) {
  // Bare ends the process on a hash of what is no buffer, where Node throws
  if (!b4a.isBuffer(secret)) throw CeroError.INVALID('secret must be a buffer')
  let pair = kpCache.get(secret)
  if (!pair) kpCache.set(secret, (pair = crypto.encryptionKeyPair(crypto.hash([NS, secret]))))
  return pair
}

/**
 * A handled row old enough to forget; one whose `handled` is no time is not.
 *
 * @param {import('./index.js').Mail} mail
 * @returns {boolean}
 */
export function aged({ handled }) {
  return isTime(handled) && Date.now() - handled >= HANDLED_FOR
}

function exclusive(store, key, fn) {
  let held = using.get(store)
  if (!held) using.set(store, (held = new Map()))
  return keyedTurn(held, b4a.toHex(key), fn)
}

/**
 * Erase the core a message travelled in, once nothing reads it. Corestore leaves a core that
 * still has a session open, and that is an error here, not silence. Nothing is erased once `live`
 * says no, or the store is closing. Resolves true once no such core is stored.
 *
 * @param {import('corestore')} store
 * @param {Uint8Array} key
 * @param {() => boolean} [live]
 * @returns {Promise<boolean>}
 */
export function erase(store, key, live = () => true) {
  return exclusive(store, key, async () => {
    if (!live() || store.closing) return false
    if (!(await store.storage.hasCore(crypto.discoveryKey(key)))) return true
    const [gone] = await purge(store, key)
    if (!gone) throw CeroError.CONFLICT(`mailbox: ${b4a.toHex(key)} is still open, not erased`)
    return true
  })
}

/**
 * Erase as `erase` does, holding the erase in `set` until it settles, so a close can wait for it.
 *
 * @param {Set<Promise<boolean>>} set
 * @param {import('corestore')} store
 * @param {Uint8Array} key
 * @param {() => boolean} [live]
 * @returns {Promise<boolean>}
 */
export async function trackErase(set, store, key, live) {
  const erasing = erase(store, key, live)
  set.add(erasing)
  try {
    return await erasing
  } finally {
    set.delete(erasing)
  }
}

/**
 * Receives at the address a secret owns, direct from the sender or from a mirror. A message is
 * kept in `box` from before its block is read until `onmessage` resolves, as a row naming its
 * core, never the message, and its id stays there for HANDLED_FOR once handled; one that does not
 * open in time, or that `onmessage` resolves `false` on, is dropped.
 * A core the inbox fetched is erased once dropped, or once handled with `keep` false; one this
 * device held already is left alone, and so is one whose message is found at a start in a row
 * written before its block was read: that row does not say the inbox fetched it, so nothing is
 * erased for it, whatever `keep` says or `onmessage` resolves.
 */
export class Inbox extends ReadyResource {
  /**
   * @param {import('../network/index.js').Network} network
   * @param {Uint8Array} secret
   * @param {{ box: import('./index.js').Box, onmessage: (message: Uint8Array) => unknown, onerror: (err: Error) => void, keep?: boolean, timeout?: number, after?: Promise<void>[], siblings?: () => Inbox[] }} opts  `after`: closes to wait for before it opens. `siblings`: the other inboxes on its box at its address, as of the call.
   */
  constructor(
    network,
    secret,
    { box, onmessage, onerror, keep = true, timeout = 30000, after = [], siblings = () => [] }
  ) {
    super()
    this.network = network
    this.keyPair = keyPair(secret)
    this.address = this.keyPair.publicKey
    /** @private */
    this._dk = crypto.discoveryKey(this.address)
    this.box = box
    this.onmessage = onmessage
    this.onerror = onerror
    this.keep = keep
    this.timeout = timeout
    /** @private */
    this._mail = new Map() // id → { key, queued, busy }: queued by peers, or read or handled now
    /** @private */
    this._turns = new Map() // peer → the ids it announced, waiting, in turn order
    /** @private */
    this._load = new Map() // remote key → its reads in flight
    /** @private */
    this._behind = new Set() // peers that announced more than QUEUED
    /** @private */
    this._reading = 0
    /** @private */
    this._kept = [] // rows found at open, still to read
    /** @private */
    this._handled = new Map() // id → when it was handled, oldest first
    /** @private */
    this._erasing = new Set()
    /** @private */
    this._landing = new Map() // read → its id, up to its row in the box
    /** @private */
    this._waiting = new Set() // cores open for a block still to come
    /** @private */
    this._after = after
    /** @private */
    this._siblings = siblings
    /** @private */
    this._session = null
    /** @private */
    this._discovery = null
    /** @private */
    this._core = null
  }

  /**
   * @param {string} id
   * @param {Partial<import('./index.js').Mail>} [extra]
   * @returns {Promise<unknown>}
   * @private
   */
  _putRow(id, extra) {
    return this.box.put({ id, address: this.address, message: EMPTY, ...extra })
  }

  /** @private */
  async _open() {
    // one still closing at this address may yet leave a row: the box is read once it has
    await Promise.allSettled(this._after)
    const handled = []
    for (const mail of await this.box.list()) {
      if (!b4a.equals(mail.address, this.address)) continue
      if (mail.handled) {
        if (!isTime(mail.handled)) {
          mail.handled = Date.now()
          await this._putRow(mail.id, { handled: mail.handled, fetched: mail.fetched })
        }
        handled.push(mail)
      } else {
        this._keep(mail)
      }
    }
    this._next()
    handled.sort((a, b) => a.handled - b.handled)
    for (const mail of handled) this._handled.set(mail.id, mail.handled)
    await this._prune()
    const { mirrors } = this.network
    this._session = this.network.wakeup.session(this.address, {
      discoveryKey: this._dk,
      onannounce: (entries, peer) => this._onannounce(entries, peer),
      onpeerremove: (peer) => {
        const ids = this._turns.get(peer)
        this._behind.delete(peer)
        if (!ids) return
        this._turns.delete(peer)
        for (const id of ids) {
          const mail = this._mail.get(id)
          if (--mail.queued === 0 && !mail.busy) this._mail.delete(id)
        }
      }
    })
    // active on both ends: whichever side comes second is the one that looks the other up
    this._discovery = this.network.join(this._dk)
    if (mirrors.length) {
      // a mirror tells of an address only a peer that put a core under it, and the network stays
      // connected to one only while it has a core there: the core of the address itself, empty
      this._core = this.network.store.get({ key: this.address })
      this.network.peering().addCoreBackground(this._core, {
        keys: mirrors,
        pick: mirrors.length,
        referrer: this.address
      })
    }
  }

  /** @private */
  async _close() {
    this._session?.destroy()
    // the unannounce is a DHT round trip, never waited on
    this._discovery?.destroy().catch(safetyCatch)
    // nothing more is fetched: its sender counts a message delivered once its block is stored
    for (const core of this._waiting) core.close().catch(safetyCatch)
    await Promise.allSettled([...this._landing.keys(), ...this._erasing, this._core?.close()])
  }

  /**
   * Take over the reads an inbox that closed at this address left unsettled: each waits for its
   * block as it did there, so one that lands after that close is still handed over.
   *
   * @returns {Promise<void>}
   */
  async inherit() {
    for (const mail of await this.box.list()) {
      if (!mail.handled && b4a.equals(mail.address, this.address)) this._keep(mail, true)
    }
    this._next()
  }

  // a row to read, unless this inbox has it, or one still open at this address is reading it: it is that inbox's until its read settles or it closes
  /** @private */
  _keep({ id, fetched }, wait = false) {
    if (this._mail.has(id)) return
    for (const sib of this._siblings()) {
      for (const read of sib._landing.values()) if (read === id) return
    }
    this._mail.set(id, { key: b4a.from(id, 'hex'), queued: 0, busy: true })
    this._kept.push({ id, fetched, wait })
  }

  // a key stays queued by every peer that announced it, so a read that failed is tried through the
  // next one
  /** @private */
  _onannounce(entries, peer) {
    const ids = this._turns.get(peer) || new Set()
    for (const { key } of entries) {
      // a mirror lists the core of the address with the mail under it
      if (b4a.equals(key, this.address)) continue
      const id = b4a.toHex(key)
      if (ids.has(id) || this._handled.has(id)) continue
      if (ids.size >= QUEUED) {
        this._behind.add(peer)
        break
      }
      let mail = this._mail.get(id)
      if (!mail) this._mail.set(id, (mail = { key, queued: 0, busy: false }))
      mail.queued++
      ids.add(id)
    }
    if (ids.size && !this._turns.has(peer)) this._turns.set(peer, ids)
    this._next()
  }

  /**
   * @param {string} id
   * @param {Promise<{ id: string, message: Uint8Array, fetched: boolean } | null | undefined>} landing
   * @param {() => void} [done]  Called once the read settles, before the next one is started.
   * @private
   */
  _runRead(id, landing, done) {
    this._reading++
    this._read(id, landing)
      .catch((err) => this.onerror(err))
      .finally(() => {
        this._reading--
        done?.()
        this._next()
      })
  }

  /** @private */
  _next() {
    while (this._kept.length && this._reading < READS && !this.closing) {
      const mail = this._kept.shift()
      this._runRead(mail.id, this._resume(mail))
    }
    for (const [peer, ids] of this._turns) {
      if (this._reading >= READS || this.closing) return
      let from = peerHex.get(peer)
      if (!from) peerHex.set(peer, (from = b4a.toHex(peer.stream.remotePublicKey)))
      const load = this._load.get(from) || 0
      if (load >= PER_PEER) continue
      const id = idle(ids, this._mail)
      if (id === null) continue
      ids.delete(id)
      if (ids.size === 0 && this._behind.delete(peer)) this._session.lookup(peer)
      // to the back of the turn
      this._turns.delete(peer)
      if (ids.size) this._turns.set(peer, ids)
      const mail = this._mail.get(id)
      mail.queued--
      mail.busy = true
      this._load.set(from, load + 1)
      this._runRead(id, this._land(id, mail.key), () => {
        const left = this._load.get(from) - 1
        if (left) this._load.set(from, left)
        else this._load.delete(from)
      })
    }
  }

  // done with it, unless `retry` and a peer still has it queued
  /** @private */
  _settle(id, retry = false) {
    const mail = this._mail.get(id)
    mail.busy = false
    if (retry && mail.queued > 0) return
    this._mail.delete(id)
    if (mail.queued > 0) for (const ids of this._turns.values()) ids.delete(id)
  }

  /** @private */
  async _read(id, landing) {
    this._landing.set(landing, id)
    const mail = await landing.finally(() => this._landing.delete(landing))
    if (!mail) return
    // past it the slot is free, and the message stays in the box until its handler resolves
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, this.timeout)
      timer.unref()
      this._handle(mail).finally(() => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  // in the box before its block is asked for, with no `fetched` until it was read: killed in between, the next start hands it over and erases nothing
  /** @private */
  async _land(id, key) {
    // one box for every address: a row another address keeps under this id stays as it is
    const row = await this.box.get(id)
    // closed while its row was looked up: nothing is written for a key it never asked for
    if ((row && !b4a.equals(row.address, this.address)) || this.closing) return this._settle(id)
    await this._putRow(id)
    const { held, message } = await this._unseal(key, { timeout: this.timeout })
    // a core this device already held is not the inbox's to erase, whatever is announced here
    const fetched = !held
    if (!message) {
      if (this.closing) return this._settle(id)
      await this.box.del(id)
      await this._drop(id, fetched, true)
      return null
    }
    await this._putRow(id, { fetched })
    return { id, message, fetched }
  }

  // kept from before a restart: its message is read from its core as this device holds it, never from a peer, unless `wait`
  /** @private */
  async _resume({ id, fetched, wait }) {
    const { held, message } = await this._unseal(
      b4a.from(id, 'hex'),
      wait ? { timeout: this.timeout } : { wait: false }
    )
    if (message) return { id, message, fetched }
    // a read its own close cut short says nothing of the row: it waits for the next inbox at its address
    if (this.closing) return this._settle(id)
    await this.box.del(id)
    // a peer that announced it while its row waited still has it queued: it is read from there
    await this._drop(id, fetched && held, true)
  }

  // the message in a core, and whether this device held the core before
  /** @private */
  _unseal(key, opts) {
    const { store } = this.network
    return exclusive(store, key, async () => {
      const held = await store.storage.hasCore(crypto.discoveryKey(key))
      // checked last before the core opens: a close from here on finds it among those waiting
      if (this.closing) opts = { wait: false }
      if (!held && opts.wait === false) return { held, message: null }
      const core = store.get({ key })
      this._waiting.add(core)
      try {
        return { held, message: crypto.decrypt(await core.get(0, opts), this.keyPair) }
      } catch {
        return { held, message: null } // nobody served it in time, or the inbox closed
      } finally {
        this._waiting.delete(core)
        await core.close()
      }
    })
  }

  // nothing of it stays, so the next announce (a mirror's, a reconnect's) reads it again
  /** @private */
  async _drop(id, fetched, retry) {
    try {
      if (fetched) {
        await trackErase(
          this._erasing,
          this.network.store,
          b4a.from(id, 'hex'),
          () => !this.closing
        )
      }
    } finally {
      this._settle(id, retry)
    }
  }

  // dropped once handled; one that throws stays for the next time this address is received
  /** @private */
  async _handle({ id, message, fetched }) {
    // closing, it hands nothing over: the message waits in the box for the next inbox at its address
    if (this.closing) return this._settle(id)
    let taken
    try {
      taken = (await this.onmessage(message)) !== false
    } catch (err) {
      return this.onerror(err)
    }
    try {
      // turned away as the inbox closes, it is kept as handled for the next start to erase
      if (!taken && !(this.closing && fetched)) {
        await this.box.del(id)
        return await this._drop(id, fetched, false)
      }
      // on a handled row, `fetched` is a core still to erase: the next start does it if this cannot
      const erasing = (!taken || !this.keep) && fetched
      const handled = Date.now()
      // in place of its row
      await this._putRow(id, { handled, fetched: erasing })
      this._handled.set(id, handled)
      await this._prune()
      // none once closing: the next mailbox open erases what was handled with keep false
      if (
        erasing &&
        (await trackErase(
          this._erasing,
          this.network.store,
          b4a.from(id, 'hex'),
          () => !this.closing
        ))
      ) {
        await this._putRow(id, { handled })
      }
      this._settle(id)
    } catch (err) {
      // closed meanwhile, its box may be gone with it: unrecorded, it comes again the next time its address is received
      if (!this.closed) this.onerror(err)
    }
  }

  // the oldest go once HANDLED_FOR old, or past the ceiling
  /** @private */
  async _prune() {
    for (const [id, handled] of this._handled) {
      if (this._handled.size <= HANDLED && Date.now() - handled < HANDLED_FOR) break
      this._handled.delete(id)
      await this.box.del(id)
    }
  }
}

function isTime(handled) {
  return handled > EPOCH && handled <= Date.now()
}

function idle(ids, mail) {
  for (const id of ids) if (!mail.get(id).busy) return id
  return null
}
