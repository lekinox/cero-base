import ReadyResource from 'ready-resource'
import safetyCatch from 'safety-catch'
import crypto from 'hypercore-crypto'
import b4a from 'b4a'

import { CeroError } from '../lib/errors.js'
import { keyedTurn } from '../lib/wait.js'
import { MAX_AGE } from '../lib/constants.js'
import { purge } from '../network/purge.js'

const NS = b4a.from('cero/mailbox')
const READS = 16
const PER_PEER = 4
const QUEUED = 32
const HANDLED = 65536
const EPOCH = Date.UTC(2026, 0)
const EMPTY = b4a.alloc(0)

const using = new WeakMap()
const remoteKeys = new WeakMap()
const keyPairs = new WeakMap()

/**
 * The keypair behind the address a secret owns.
 *
 * @param {Uint8Array} secret
 * @returns {{ publicKey: Uint8Array, secretKey: Uint8Array }}
 */
export function keyPair(secret) {
  if (!b4a.isBuffer(secret)) throw CeroError.INVALID('secret must be a buffer')
  let pair = keyPairs.get(secret)
  if (!pair) {
    pair = crypto.encryptionKeyPair(crypto.hash([NS, secret]))
    keyPairs.set(secret, pair)
  }
  return pair
}

/**
 * A time over MAX_AGE ago, so what waits on it is given up; a value that is no time is not.
 *
 * @param {number} [time]
 * @param {number} [now]
 * @returns {boolean}
 */
export function aged(time, now = Date.now()) {
  return isTime(time, now) && now - time >= MAX_AGE
}

function exclusive(store, key, task) {
  let held = using.get(store)
  if (!held) {
    held = new Map()
    using.set(store, held)
  }
  return keyedTurn(held, b4a.toHex(key), task)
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
 * Erase as `erase` does, holding the erase in `pending` until it settles, so a close can wait for it.
 *
 * @param {Set<Promise<boolean>>} pending
 * @param {import('corestore')} store
 * @param {Uint8Array} key
 * @param {() => boolean} [live]
 * @returns {Promise<boolean>}
 */
export async function trackErase(pending, store, key, live) {
  const erasing = erase(store, key, live)
  pending.add(erasing)
  try {
    return await erasing
  } finally {
    pending.delete(erasing)
  }
}

/**
 * Receives at the address a secret owns, direct from the sender or from a mirror. A message is
 * kept in `box` from before its block is read until `onmessage` resolves, as a row naming its
 * core, never the message, and its id stays there for MAX_AGE once handled; one that does not
 * open in time, or that `onmessage` resolves `false` on, is dropped.
 * A core the inbox fetched is erased once dropped, or once handled with `keep` false; one this
 * device held already is left alone, and so is one whose message is found at a start in a row
 * written before its block was read: that row does not say the inbox fetched it, so nothing is
 * erased for it, whatever `keep` says or `onmessage` resolves.
 */
export class Inbox extends ReadyResource {
  /**
   * @param {{ network: import('../network/index.js').Network, secret: Uint8Array, box: import('./index.js').Box, onmessage: (message: Uint8Array) => unknown, onerror: (err: Error) => void, keep?: boolean, timeout?: number, after?: Promise<void>[], siblings?: () => Inbox[] }} opts  `after`: closes to wait for before it opens. `siblings`: the other inboxes on its box at its address, as of the call.
   */
  constructor({
    network,
    secret,
    box,
    onmessage,
    onerror,
    keep = true,
    timeout = 30000,
    after = [],
    siblings = () => []
  }) {
    super()
    this.network = network
    this.keyPair = keyPair(secret)
    this.address = this.keyPair.publicKey
    /** @private */
    this._dk = crypto.discoveryKey(this.address)
    this.box = box
    this._onMessage = onmessage
    this.onerror = onerror
    this.keep = keep
    this._timeout = timeout
    /** @private */
    this._mail = new Map()
    /** @private */
    this._turns = new Map()
    /** @private */
    this._load = new Map()
    /** @private */
    this._behind = new Set()
    /** @private */
    this._reading = 0
    /** @private */
    this._kept = []
    /** @private */
    this._handled = new Map()
    /** @private */
    this._erasing = new Set()
    /** @private */
    this._landing = new Map()
    /** @private */
    this._waiting = new Set()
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
          mail.queued--
          if (mail.queued === 0 && !mail.busy) this._mail.delete(id)
        }
      }
    })
    this._discovery = this.network.join(this._dk)
    if (mirrors.length) {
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
    this._discovery?.destroy().catch(safetyCatch)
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

  /** @private */
  _keep({ id, fetched }, wait = false) {
    if (this._mail.has(id)) return
    for (const sibling of this._siblings()) {
      for (const read of sibling._landing.values()) if (read === id) return
    }
    this._mail.set(id, { key: b4a.from(id, 'hex'), queued: 0, busy: true })
    this._kept.push({ id, fetched, wait })
  }

  /** @private */
  _onannounce(entries, peer) {
    const ids = this._turns.get(peer) || new Set()
    for (const { key } of entries) {
      if (b4a.equals(key, this.address)) continue
      const id = b4a.toHex(key)
      if (ids.has(id) || this._handled.has(id)) continue
      if (ids.size >= QUEUED) {
        this._behind.add(peer)
        break
      }
      let mail = this._mail.get(id)
      if (!mail) {
        mail = { key, queued: 0, busy: false }
        this._mail.set(id, mail)
      }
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
      let from = remoteKeys.get(peer)
      if (!from) {
        from = b4a.toHex(peer.stream.remotePublicKey)
        remoteKeys.set(peer, from)
      }
      const load = this._load.get(from) || 0
      if (load >= PER_PEER) continue
      const id = idle(ids, this._mail)
      if (id === null) continue
      ids.delete(id)
      if (ids.size === 0 && this._behind.delete(peer)) this._session.lookup(peer)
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
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, this._timeout)
      timer.unref()
      this._handle(mail).finally(() => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  /** @private */
  async _land(id, key) {
    const row = await this.box.get(id)
    if ((row && !b4a.equals(row.address, this.address)) || this.closing) return this._settle(id)
    await this._putRow(id)
    const { held, message } = await this._unseal(key, { timeout: this._timeout })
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

  /** @private */
  async _resume({ id, fetched, wait }) {
    const { held, message } = await this._unseal(
      b4a.from(id, 'hex'),
      wait ? { timeout: this._timeout } : { wait: false }
    )
    if (message) return { id, message, fetched }
    if (this.closing) return this._settle(id)
    await this.box.del(id)
    await this._drop(id, fetched && held, true)
  }

  /** @private */
  _unseal(key, opts) {
    const { store } = this.network
    return exclusive(store, key, async () => {
      const held = await store.storage.hasCore(crypto.discoveryKey(key))
      if (this.closing) opts = { wait: false }
      if (!held && opts.wait === false) return { held, message: null }
      const core = store.get({ key })
      this._waiting.add(core)
      try {
        return { held, message: crypto.decrypt(await core.get(0, opts), this.keyPair) }
      } catch {
        return { held, message: null }
      } finally {
        this._waiting.delete(core)
        await core.close()
      }
    })
  }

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

  /** @private */
  async _handle({ id, message, fetched }) {
    if (this.closing) return this._settle(id)
    let taken
    try {
      taken = (await this._onMessage(message)) !== false
    } catch (err) {
      return this.onerror(err)
    }
    try {
      if (!taken && !(this.closing && fetched)) {
        await this.box.del(id)
        return await this._drop(id, fetched, false)
      }
      const erasing = (!taken || !this.keep) && fetched
      const handled = Date.now()
      await this._putRow(id, { handled, fetched: erasing })
      this._handled.set(id, handled)
      await this._prune()
      const erased =
        erasing &&
        (await trackErase(
          this._erasing,
          this.network.store,
          b4a.from(id, 'hex'),
          () => !this.closing
        ))
      if (erased) await this._putRow(id, { handled })
      this._settle(id)
    } catch (err) {
      if (!this.closed) this.onerror(err)
    }
  }

  /** @private */
  async _prune() {
    for (const [id, handled] of this._handled) {
      if (this._handled.size <= HANDLED && Date.now() - handled < MAX_AGE) break
      this._handled.delete(id)
      await this.box.del(id)
    }
  }
}

function isTime(time, now = Date.now()) {
  return time > EPOCH && time <= now
}

function idle(ids, mailById) {
  for (const id of ids) if (!mailById.get(id).busy) return id
  return null
}
