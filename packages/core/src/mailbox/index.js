import ReadyResource from 'ready-resource'
import safetyCatch from 'safety-catch'
import crypto from 'hypercore-crypto'
import b4a from 'b4a'
import Hypercore from 'hypercore'

import { Inbox, keyPair, aged, trackErase } from './inbox.js'
import { Post } from './post.js'
import { CeroError } from '../lib/errors.js'

const EMPTY = b4a.alloc(0)

/**
 * @typedef {object} Mail
 * @property {string} id                 Unique per message, hex.
 * @property {string} [name]             The core it travels in, so a restart sends it on the same core.
 * @property {Uint8Array} address        Where it goes, or where it arrived.
 * @property {Uint8Array} message      Sent: as `sealed` says. Received: empty, it stays in its core.
 * @property {Uint8Array[]} [mirrors]    Where a sent message waits for an owner who is offline.
 * @property {boolean} [keep]            False erases the sender's copy once a device or a mirror stored it.
 * @property {boolean} [fetched]         The inbox fetched the core it arrived in, so it may erase it; on a handled row, it still has to.
 * @property {number} [handled]          When it was handled: the id is remembered for a while.
 * @property {boolean} [sealed]          Sent: `message` is sealed to the address, not in the clear.
 * @property {number} [createdAt]        Sent: when, in ms. One over 30 days old is dropped unsent at the next start; one without is sent.
 *
 * @typedef {object} Box                 Where mail is kept; memory unless given a persistent one.
 * @property {() => Promise<Mail[]>} list
 * @property {(id: string) => Promise<Mail | null>} get   The one row under an id, null when there is none.
 * @property {(mail: Mail) => Promise<unknown>} put
 * @property {(id: string) => Promise<unknown>} del
 *
 * @typedef {object} MailboxOpts
 * @property {import('../network/index.js').Network} network  Messages travel as cores in its store.
 * @property {Box} [inbox]                   Keeps a received message until it was handled.
 * @property {Box} [outbox]                  Keeps a sent message until a device or a mirror stored it, or it is 30 days old.
 * @property {(err: Error) => void} [onerror] Called when a message fails to be handled or sent.
 */

/**
 * A device's mailbox. It receives at the addresses it holds the secret of, and sends to any
 * address. Both ends keep their mail until it is done with: the outbox until a device or a
 * mirror stored it, the inbox until it was handled. Give it persistent boxes and that survives a
 * restart: it sends again what was not stored and hands over again what was not handled, so a
 * message may arrive twice. One nobody stored in 30 days is dropped at a start, unsent.
 */
export class Mailbox extends ReadyResource {
  /** @param {MailboxOpts} opts */
  constructor({
    network,
    inbox = memory(),
    outbox = memory(),
    onerror = (err) => console.error(err)
  } = {}) {
    super()
    if (!network) throw CeroError.REQUIRED('network')
    if (typeof inbox.get !== 'function') throw CeroError.INVALID('inbox box has no get(id)')
    this.network = network
    this.inbox = inbox
    this.outbox = outbox
    this.onerror = onerror
    /** @private */
    this._resources = new Set()
    /** @private */
    this._erasing = new Set()
  }

  /**
   * The address a secret owns: share it, anyone can send to it, only the secret opens.
   *
   * @param {Uint8Array} secret
   * @returns {Uint8Array}
   */
  static getAddress(secret) {
    return keyPair(secret).publicKey
  }

  /**
   * The key pair behind the address: seal to `publicKey` with `crypto.encrypt`, open with
   * `crypto.decrypt(sealed, pair)`.
   *
   * @param {Uint8Array} secret
   * @returns {{ publicKey: Uint8Array, secretKey: Uint8Array }}
   */
  static keyPair(secret) {
    return keyPair(secret)
  }

  /** @private */
  async _open() {
    for (const mail of await this.inbox.list()) {
      if (aged(mail.handled)) await this.inbox.del(mail.id)
      else if (mail.handled && mail.fetched) await this._owed(mail)
    }
    await this.network.ready()
    for (const mail of await this.outbox.list()) {
      if (aged(mail.createdAt)) await this._drop(mail)
      else this._deliver(mail)
    }
  }

  /** @private */
  async _close() {
    const open = [...this._resources]
    this._resources.clear()
    await Promise.allSettled([...open.map((resource) => resource.close()), ...this._erasing])
  }

  /**
   * Receive the messages sent to the address `secret` owns, until the returned inbox closes.
   * A message stays in the inbox until `onMessage` resolves; one it did not finish is handed
   * over again the next time this address is received. One it resolves `false` on was not for
   * this address: it is erased as one that does not open. A message that was being read when the
   * app was killed or its inbox closed is handed over at the next start and stays on the device,
   * whatever `keep` says or `onMessage` resolves.
   *
   * @param {Uint8Array} secret
   * @param {(message: Uint8Array) => unknown} onMessage
   * @param {{ keep?: boolean, timeout?: number }} [opts]  `keep`: false erases each message from this device once handled. `timeout`: ms a message has to arrive once announced, and again to be handled, 30 s by default.
   * @returns {{ close: () => Promise<void> }}
   */
  receive(secret, onMessage, { keep = true, timeout } = {}) {
    const address = keyPair(secret).publicKey
    const after = []
    for (const resource of this._resources) {
      if (resource instanceof Inbox && resource.closing && b4a.equals(resource.address, address)) {
        after.push(resource.closing)
      }
    }
    const siblings = () => {
      const found = []
      for (const resource of this._resources) {
        if (
          resource instanceof Inbox &&
          resource !== inbox &&
          b4a.equals(resource.address, address)
        ) {
          found.push(resource)
        }
      }
      return found
    }
    const inbox = new Inbox({
      network: this.network,
      secret,
      box: this.inbox,
      onmessage: onMessage,
      onerror: this.onerror,
      keep,
      timeout,
      after,
      siblings
    })
    this._track(inbox)
    inbox.once('close', () => {
      for (const sibling of siblings()) sibling.inherit().catch(this.onerror)
    })
    inbox.ready().catch(this.onerror)
    return inbox
  }

  /**
   * Send a message to an address. Resolves once the outbox keeps it; it is delivered in the
   * background, and dropped from the outbox once the owner or a mirror stored it, or at the first
   * start 30 days after it was sent, its core erased.
   *
   * @param {Uint8Array} address
   * @param {Uint8Array} message
   * @param {{ mirrors?: Uint8Array[], keep?: boolean }} [opts]  `mirrors`: where it waits for an owner who is offline, the network's by default. `keep`: false erases it from this device once a device or a mirror stored it.
   * @returns {Promise<void>}
   */
  async send(address, message, { mirrors = this.network.mirrors, keep = true } = {}) {
    if (this.closing) throw CeroError.CLOSED('Mailbox')
    if (!this.opened) await this.ready()
    const mail = {
      id: b4a.toHex(crypto.randomBytes(16)),
      name: b4a.toHex(crypto.randomBytes(32)),
      address,
      message: crypto.encrypt(message, address),
      mirrors,
      keep,
      sealed: true,
      createdAt: Date.now()
    }
    try {
      await this.outbox.put(mail)
    } catch (err) {
      if (this.closing) throw CeroError.CLOSED('Mailbox')
      throw err
    }
    if (this.closing) throw CeroError.CLOSED('Mailbox')
    this._deliver(mail)
  }

  /** @private */
  _deliver({ id, name, address, message, mirrors, keep = true, sealed = false }) {
    const post = new Post({ network: this.network, address, message, mirrors, name, sealed })
    this._track(post)
    deliver(post, () => this.outbox.del(id))
      .then(() => keep || this._erase(post.key).catch(this.onerror))
      .catch(safetyCatch)
  }

  /** @private */
  async _drop({ id, name }) {
    try {
      if (await this._erase(await sentKey(this.network.store, name))) await this.outbox.del(id)
    } catch (err) {
      this.onerror(err)
    }
  }

  /** @private */
  _erase(key) {
    return trackErase(this._erasing, this.network.store, key, () => !this.closing)
  }

  /** @private */
  async _owed({ id, address, handled }) {
    try {
      if (await this._erase(b4a.from(id, 'hex'))) {
        await this.inbox.put({ id, address, message: EMPTY, handled })
      }
    } catch (err) {
      this.onerror(err)
    }
  }

  /** @private */
  _track(resource) {
    this._resources.add(resource)
    resource.once('close', () => this._resources.delete(resource))
  }
}

async function deliver(post, ondelivered) {
  try {
    await post.ready()
    await post.delivered
    await ondelivered()
  } finally {
    await post.close()
  }
}

// the key of the core named `name`, derived as the store does, without opening it
async function sentKey(store, name) {
  const { publicKey } = await store.createKeyPair(name)
  return Hypercore.key({ version: store.manifestVersion, signers: [{ publicKey }] })
}

/** @returns {Box} */
function memory() {
  const kept = new Map()
  return {
    list: async () => [...kept.values()],
    get: async (id) => kept.get(id) ?? null,
    put: async (mail) => kept.set(mail.id, mail),
    del: async (id) => kept.delete(id)
  }
}
