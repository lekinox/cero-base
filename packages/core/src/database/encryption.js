import Autobee from 'autobee'
import autobeeEncryption from 'autobee/lib/encryption.js'
import crypto from 'hypercore-crypto'
import c from 'compact-encoding'
import b4a from 'b4a'

import hid from 'hypercore-id-encoding'

import { CeroError } from '../lib/errors.js'
import { Identity } from '../identity/index.js'

const { AutobeeEncryption } = autobeeEncryption

// the same derivation constant autobee's encryption uses
const NS_HASH_KEY = crypto.namespace('autobase', 4)[2]

const NS_BLOBS = crypto.namespace('cero/blobs', 1)[0]

/**
 * Encryption key for a rotation epoch's blob cores.
 *
 * @param {Uint8Array} entropy
 * @returns {Uint8Array}
 */
export function blobEpochKey(entropy) {
  return crypto.hash([NS_BLOBS, entropy])
}

// autobee reads and writes under key 0 only. Until it takes key ids from its instance (keyId,
// getEntropy), the same two changes are applied to the base class every provider comes from
const baseGetKeys = AutobeeEncryption.prototype.getKeys
const baseEncrypt = AutobeeEncryption.prototype.encrypt

AutobeeEncryption.prototype.getKeys = async function (id, ctx) {
  if (!id) return baseGetKeys.call(this, id, ctx)
  const block = this.blockKey(await this.auto.getEntropy(id, ctx), ctx)
  return { id, block, hash: crypto.hash([NS_HASH_KEY, block]) }
}

AutobeeEncryption.prototype.encrypt = function (index, block, fork, ctx) {
  const keyId = this.auto.keyId || 0
  if (!keyId) return baseEncrypt.call(this, index, block, fork, ctx)
  const current = Object.create(this)
  current.getKeys = (id, c) => this.getKeys(keyId, c)
  return baseEncrypt.call(current, index, block, fork, ctx)
}

// a block in plain (padding type 0) was written without the key: apply lets it carry a join only
const baseDecrypt = AutobeeEncryption.prototype.decrypt

AutobeeEncryption.prototype.decrypt = function (index, block, ctx) {
  if (!this.isCompat(ctx, index) && block[0] === 0) this.auto.plain?.add(plainId(ctx.key, index))
  return baseDecrypt.call(this, index, block, ctx)
}

/**
 * @param {Uint8Array} key  The writer core's key.
 * @param {number} index
 * @returns {string}
 */
export function plainId(key, index) {
  return `${b4a.toHex(key)}:${index}`
}

/**
 * Prime a keyring from a local core's persisted epoch stash.
 *
 * @param {Keyring} keyring
 * @param {import('hypercore')} local
 * @returns {Promise<void>}
 */
export async function loadEpochs(keyring, local) {
  const saved = await local.getUserData('cero/epochs').catch(() => null)
  if (!saved) return
  try {
    for (const e of c.decode(epochEntries, saved)) keyring.add(e.stamp, e.entropy, e.epoch)
  } catch {
    // corrupt userData — epochs re-hydrate from announcements
  }
}

/**
 * A rotation announcement's envelope list — one box per device row, sealed to its device key and
 * addressed by its writer id.
 *
 * @param {Array<{ id: string, key: Uint8Array }>} devices
 * @param {Uint8Array} secret
 * @returns {Array<{ id: string, box: Uint8Array }>}
 */
export function seal(devices, secret) {
  return devices.map((d) => ({ id: d.id, box: Identity.seal(d.key, secret) }))
}

/**
 * @param {import('../identity/index.js').Identity} identity  Whose device key opens the box.
 * @param {string} id  This device's writer id in the database.
 * @param {Uint8Array} wrapped
 * @returns {Generator<Uint8Array, void, unknown>}
 */
export function* opened(identity, id, wrapped) {
  // one sealed before this device had a writer is addressed by its device key
  const device = hid.encode(identity.device.publicKey)
  for (const w of c.decode(wraps, wrapped)) {
    if (w.id !== id && w.id !== device) continue
    const secret = identity.unseal(w.box)
    if (secret) yield secret
  }
}

/** @type {import('compact-encoding').Encoder<Array<{ id: string, box: Uint8Array }>>} */
export const wraps = c.array({
  preencode(state, w) {
    c.string.preencode(state, w.id)
    c.buffer.preencode(state, w.box)
  },
  encode(state, w) {
    c.string.encode(state, w.id)
    c.buffer.encode(state, w.box)
  },
  decode(state) {
    return { id: c.string.decode(state), box: c.buffer.decode(state) }
  }
})

/**
 * Wire codec for locally persisted / pairing-delivered epoch secrets.
 *
 * @type {import('compact-encoding').Encoder<Array<{ epoch: number, stamp: number, entropy: Uint8Array }>>}
 */
export const epochEntries = c.array({
  preencode(state, e) {
    c.uint.preencode(state, e.epoch)
    c.uint.preencode(state, e.stamp)
    c.fixed32.preencode(state, e.entropy)
  },
  encode(state, e) {
    c.uint.encode(state, e.epoch)
    c.uint.encode(state, e.stamp)
    c.fixed32.encode(state, e.entropy)
  },
  decode(state) {
    return {
      epoch: c.uint.decode(state),
      stamp: c.uint.decode(state),
      entropy: c.fixed32.decode(state)
    }
  }
})

/**
 * Per-database registry of rotation epochs.
 */
export class Keyring {
  constructor() {
    /** @type {Map<number, Uint8Array>} stamp → entropy */
    this.entropies = new Map()
    /** @type {Map<number, number>} stamp → apply-order sequence */
    this.seqs = new Map()
    /** stamp used for new blocks, picked from the epoch rows (rotation.js) */
    this.current = 0
    /** sequence of the current epoch (0 = base era) */
    this.seq = 0
    /** @type {(() => void) | null} called when an epoch is learned or dropped */
    this.onchange = null
    /** @type {((stamp: number) => Uint8Array | null) | null} asked for a key a block needs and it lacks */
    this.onmiss = null
  }

  /** @returns {Array<{ epoch: number, stamp: number, entropy: Uint8Array }>} ascending by seq */
  all() {
    return [...this.entropies]
      .map(([stamp, entropy]) => ({ epoch: this.seqs.get(stamp) || 0, stamp, entropy }))
      .sort((a, b) => a.epoch - b.epoch)
  }

  /**
   * @param {number} stamp
   * @param {Uint8Array} entropy
   * @param {number} [seq]  Apply-order sequence.
   */
  add(stamp, entropy, seq = 0) {
    if (!Number.isInteger(stamp) || stamp <= 0 || stamp > 0xffffffff) {
      throw CeroError.INVALID(`epoch stamp: ${stamp}`)
    }
    if (!b4a.isBuffer(entropy) || entropy.byteLength !== 32) {
      throw CeroError.INVALID('epoch entropy must be 32 bytes')
    }
    this.entropies.set(stamp, entropy)
    if (seq) this.seqs.set(stamp, seq)
    this.onchange?.()
  }

  /**
   * @param {number} stamp
   * @returns {Uint8Array | null}
   */
  entropy(stamp) {
    return this.entropies.get(stamp) || null
  }

  /**
   * Forget an epoch (used to undo an add whose persistence failed).
   *
   * @param {number} stamp
   */
  remove(stamp) {
    this.entropies.delete(stamp)
    this.seqs.delete(stamp)
    this.onchange?.()
  }
}

/**
 * Autobee with a rotation keyring. Every provider autobee constructs (view/system factory,
 * foreign cores, ActiveWriters) picks the epochs up through the patched base class, which asks
 * this instance for `keyId` and `getEntropy`.
 */
export class EpochAutobee extends Autobee {
  /**
   * @param {import('corestore')} store
   * @param {Uint8Array | null} key
   * @param {{ keyring?: Keyring } & Record<string, unknown>} [handlers]  Autobee's options, plus the keyring.
   */
  constructor(store, key, handlers = {}) {
    super(store, key, handlers)
    /** @type {Keyring | null} */
    this.keyring = handlers.keyring || null
    /** @type {Set<string>} the writer blocks read in plain, by `plainId` */
    this.plain = new Set()
    // a block from an unknown epoch parks what read it until the keyring learns something
    if (this.keyring) this.keyring.onchange = () => this._scheduleEpochWake()
    /** @private */
    this._epochStalled = new Set()
    /** @private */
    this._epochParked = false
    /** @private */
    this._epochWake = null
  }

  /** @returns {number} the key id new blocks are written with */
  get keyId() {
    return this.keyring ? this.keyring.current : 0
  }

  // a block from an epoch not learned yet: the writer freezes over the throw, and the keyring
  // learning an epoch wakes it
  /** @param {number} id @param {{ key?: Uint8Array }} [ctx] @returns {Promise<Uint8Array>} */
  async getEntropy(id, ctx) {
    const entropy = this.keyring && (this.keyring.entropy(id) || this.keyring.onmiss?.(id))
    if (entropy) return entropy
    if (ctx?.key) this._epochStalled.add(b4a.toHex(ctx.key))
    throw CeroError.UNKNOWN_EPOCH(id)
  }

  // an UNKNOWN_EPOCH from the drain parks the pass until the keyring learns an epoch. Forward
  // the arguments: the local drain passes { local: true }
  /** @private */
  async _bumpPendingWriters(...args) {
    try {
      // a writer the view has not added is read past its first block only where it is hinted, and no
      // peer hints a device's own: a join written straight to its core would never apply here
      const { length } = this.local
      if (length > 0) this.writers.localWriter.announce(length)
      return await super._bumpPendingWriters(...args)
    } catch (err) {
      if (err?.code !== 'UNKNOWN_EPOCH') throw err
      this._epochParked = true
      return false
    }
  }

  // autobee looks every hinted writer up at once, and each lookup reads and decrypts its own copy
  // of the tree blocks they share while none is cached: 2,000 writers hinted at a start read each
  // block 20 times. A tree held whole answers with no wait on a peer: one after another, in key
  // order, each node of it is read once. One that reads another core, a peer's after a landing or
  // a remap, may wait on that peer: it keeps autobee's lookups
  /** @private */
  async _filterHints(hints) {
    const { core, context } = this.system.bee
    if (context.cores.length > 0 || core.contiguousLength < core.length) {
      return super._filterHints(hints)
    }
    const results = []
    for (const hex of [...hints.keys()].sort()) {
      await this._filterTracked(b4a.from(hex, 'hex'), hints.get(hex), results)
    }
    return results
  }

  // hints read the system bee outside the guarded drain; park and retry like everything else
  /** @private */
  async _applyWakeupHints() {
    try {
      return await super._applyWakeupHints()
    } catch (err) {
      if (err?.code !== 'UNKNOWN_EPOCH') throw err
      this._epochParked = true
      return []
    }
  }

  // a stalled core produces no wake-up of its own, only wakeup() re-adds it. The keyring learns
  // inside a drain pass, which may itself have frozen a writer: let that pass finish and detach it,
  // then wake what stalled
  /** @private */
  _scheduleEpochWake() {
    if (this._epochWake || this.closing) return
    if (!this._epochParked && !this._epochStalled.size) return
    this._epochWake = setTimeout(async () => {
      await this.update().catch(noop)
      this._epochWake = null
      if (this.closing) return
      const stalled = [...this._epochStalled]
      this._epochStalled.clear()
      this._epochParked = false
      for (const hex of stalled) this.wakeup({ key: b4a.from(hex, 'hex'), length: 0 }).catch(noop)
      this.update().catch(noop)
    }, 0)
  }
}

function noop() {}
