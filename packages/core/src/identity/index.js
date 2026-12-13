import ReadyResource from 'ready-resource'
import sodium from 'sodium-universal'
import IdentityKey from 'keet-identity-key'
import encoding from 'keet-identity-key/lib/encoding.js'
import bip39 from 'bip39-mnemonic'
import b4a from 'b4a'
import c from 'compact-encoding'
import hid from 'hypercore-id-encoding'

import { CeroError } from '../lib/errors.js'

const { ProofEncoding } = encoding
const DERIVE_PATH = ['SLIP-0021', 'cero', 'v1', 'identity', 'encryption']
const KEYS = ['id', 'publicKey', 'encryptionKey', 'topic', 'device', 'proof', 'seed']
const boxPairs = new WeakMap()
const curveKeys = new WeakMap()

/**
 * An ed25519 public key as the curve25519 key a box is sealed to, once per buffer.
 *
 * @param {Uint8Array} publicKey
 * @returns {Uint8Array | null}  Null for a key nothing can be sealed to.
 */
function curveKey(publicKey) {
  const known = curveKeys.get(publicKey)
  if (known !== undefined) return known
  let curve = null
  try {
    const converted = b4a.allocUnsafe(sodium.crypto_box_PUBLICKEYBYTES)
    sodium.crypto_sign_ed25519_pk_to_curve25519(converted, publicKey)
    if (converted.some((byte) => byte !== 0)) curve = converted
  } catch {}
  curveKeys.set(publicKey, curve)
  return curve
}

/**
 * Run `task` with the identity key a seed's phrase derives, cleared once `task` settles.
 *
 * @template T
 * @param {Uint8Array} seed
 * @param {(key: IdentityKey) => T | Promise<T>} task
 * @returns {Promise<T>}
 */
async function withMnemonic(seed, task) {
  const key = await IdentityKey.from({ mnemonic: bip39.entropyToMnemonic(seed) })
  try {
    return await task(key)
  } finally {
    key.clear()
  }
}

/**
 * @typedef {{ publicKey: Uint8Array, secretKey: Uint8Array, id: string }} KeyPair
 *
 * @typedef {object} IdentityOpts
 * @property {Uint8Array | null} [seed]           The phrase's entropy, 16 or 32 bytes: the identity it writes. A fresh one without, unless `proof` or `bare` is given.
 * @property {12 | 24} [words]                    Sizes a fresh seed.
 * @property {KeyPair} [device]                   This device's signing keypair, a fresh one by default.
 * @property {Uint8Array} [publicKey]             With `proof`: the identity as a stored or linked device holds it.
 * @property {Uint8Array | null} [encryptionKey]  With `proof`: its root encryption key.
 * @property {Uint8Array} [proof]                 The device's chain of attestations back to `publicKey`; `INVALID` unless it chains `device` to it.
 * @property {boolean} [bare]                     With no `seed` and no `proof`: a device with no identity yet. It signs as itself, its own key standing for the identity, until one attests it.
 *
 * @typedef {{ identity: Uint8Array, device: Uint8Array }} Verified
 */

/**
 * A user identity, as one of its devices holds it. The identity's secret key signs exactly one
 * thing, a device's first proof, and is never kept: everything else is signed by the device key
 * and carries the proof, so a stolen device leaks only itself. `device` and `seed` are there
 * from the start; the keys it derives are null until ready, and none changes after. It holds
 * nothing open.
 */
export class Identity extends ReadyResource {
  /** @param {IdentityOpts} [opts] */
  constructor({
    seed = null,
    words = 12,
    device = Identity.randomKeyPair(),
    publicKey = null,
    encryptionKey = null,
    proof = null,
    bare = false
  } = {}) {
    super()
    if (proof) {
      const verified = Identity.verify(proof, null, publicKey)
      if (!verified || !b4a.equals(verified.device, device.publicKey)) {
        throw CeroError.INVALID('proof does not chain this device to the identity')
      }
    } else if (seed != null) {
      if (!b4a.isBuffer(seed) || (seed.byteLength !== 16 && seed.byteLength !== 32)) {
        throw CeroError.INVALID('seed must be 16 or 32 bytes')
      }
    } else if (!bare) {
      if (words !== 12 && words !== 24) throw CeroError.INVALID('words must be 12 or 24')
      seed = Identity.randomBytes((words / 3) * 4)
    }
    /**
     * Canonical z32-encoded public key.
     *
     * @type {string | null}
     */
    this.id = null
    /** @type {Uint8Array | null} */
    this.publicKey = publicKey
    /**
     * Symmetric key for encrypting per-identity payloads.
     *
     * @type {Uint8Array | null}
     */
    this.encryptionKey = encryptionKey
    /**
     * Hash of the public key — used as the swarm topic.
     *
     * @type {Uint8Array | null}
     */
    this.topic = null
    /** @type {KeyPair} */
    this.device = { ...device, id: hid.encode(device.publicKey) }
    /** @type {Uint8Array | null} */
    this.proof = proof
    /**
     * The phrase's entropy: on the device that created or recovered the identity, never on a linked one.
     *
     * @type {Uint8Array | null}
     */
    this.seed = seed
  }

  /** @private */
  async _open() {
    const { device, seed } = this
    if (!this.proof && seed) {
      await withMnemonic(seed, async (key) => {
        this.publicKey = b4a.from(key.identityPublicKey)
        this.encryptionKey = key.keyChain.getSymmetricKey(DERIVE_PATH)
        this.proof = await IdentityKey.bootstrap(
          { identity: key.identityKeyPair },
          device.publicKey
        )
      })
    } else if (!this.proof) {
      this.publicKey = device.publicKey
      this.proof = await IdentityKey.bootstrap({ identity: device }, device.publicKey)
    }
    this.id = hid.encode(this.publicKey)
    this.topic = b4a.allocUnsafe(32)
    sodium.crypto_generichash(this.topic, this.publicKey)
    for (const name of KEYS) Object.defineProperty(this, name, { writable: false })
  }

  /**
   * Redacted — the device secret, encryptionKey and seed must never reach JSON.stringify or a
   * structured logger.
   *
   * @returns {{ id: string }}
   */
  toJSON() {
    return { id: this.id }
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    return `Identity(${this.id})`
  }

  /**
   * A proof over `data`: this device's signature, under its chain to the identity.
   *
   * @param {Uint8Array} data
   * @returns {Uint8Array}
   */
  sign(data) {
    return IdentityKey.attestData(data, this.device, this.proof)
  }

  /**
   * A proof for a new device: this device attests it, one link further down the chain.
   *
   * @param {Uint8Array} publicKey
   * @returns {Uint8Array}
   */
  link(publicKey) {
    return IdentityKey.attestDevice(publicKey, this.device, this.proof)
  }

  /**
   * Open a sealed box addressed to this device.
   *
   * @param {Uint8Array} sealed
   * @returns {Uint8Array | null}
   */
  unseal(sealed) {
    if (!b4a.isBuffer(sealed) || sealed.byteLength <= sodium.crypto_box_SEALBYTES) return null
    let pair = boxPairs.get(this)
    if (!pair) {
      pair = {
        publicKey: b4a.allocUnsafe(sodium.crypto_box_PUBLICKEYBYTES),
        secretKey: b4a.allocUnsafe(sodium.crypto_box_SECRETKEYBYTES)
      }
      sodium.crypto_sign_ed25519_pk_to_curve25519(pair.publicKey, this.device.publicKey)
      sodium.crypto_sign_ed25519_sk_to_curve25519(pair.secretKey, this.device.secretKey)
      boxPairs.set(this, pair)
    }
    const message = b4a.allocUnsafe(sealed.byteLength - sodium.crypto_box_SEALBYTES)
    const opened = sodium.crypto_box_seal_open(message, sealed, pair.publicKey, pair.secretKey)
    return opened ? message : null
  }

  /**
   * Render the underlying seed as a BIP-39 mnemonic phrase.
   *
   * @returns {string}
   */
  toPhrase() {
    if (!this.seed) {
      throw CeroError.INVALID('no phrase on this device: it was linked, not created or recovered')
    }
    return Identity.toPhrase(this.seed)
  }

  /**
   * The keys a proof chains through: the identity, then each device down to the signer.
   *
   * @param {Uint8Array} proof
   * @returns {Uint8Array[]}  Empty when it is not a proof.
   */
  static chain(proof) {
    try {
      const { identity, chain } = c.decode(ProofEncoding, proof)
      return [identity, ...chain.map((link) => link.publicKey)]
    } catch {
      return []
    }
  }

  /**
   * The identity keypair a seed writes, for what only the identity itself may sign: the pointer
   * core it is created with. Nothing else ever takes it.
   *
   * @param {Uint8Array} seed
   * @returns {Promise<{ publicKey: Uint8Array, secretKey: Uint8Array }>}
   */
  static keyPair(seed) {
    return withMnemonic(seed, ({ identityKeyPair: { publicKey, secretKey } }) => ({
      publicKey: b4a.from(publicKey),
      secretKey: b4a.from(secretKey)
    }))
  }

  /**
   * Who signed `data`: the identity a proof chains to and the device that signed, or null.
   *
   * @param {Uint8Array} proof
   * @param {Uint8Array | null} [data]        What the proof signs; null verifies the chain alone.
   * @param {Uint8Array | null} [publicKey]   The identity expected, any when omitted.
   * @returns {Verified | null}
   */
  static verify(proof, data = null, publicKey = null) {
    try {
      const expected = publicKey ? { expectedIdentity: publicKey } : {}
      const verified = IdentityKey.verify(proof, data, expected)
      return verified && { identity: verified.identityPublicKey, device: verified.devicePublicKey }
    } catch {
      return null
    }
  }

  /**
   * The seed a BIP-39 phrase writes out.
   *
   * @param {string} phrase
   * @returns {Uint8Array}
   */
  static toSeed(phrase) {
    try {
      return bip39.mnemonicToEntropy(phrase)
    } catch {
      throw CeroError.INVALID('phrase must be a BIP-39 mnemonic', 'phrase')
    }
  }

  /**
   * A seed written out as a BIP-39 phrase.
   *
   * @param {Uint8Array} seed
   * @returns {string}
   */
  static toPhrase(seed) {
    return bip39.entropyToMnemonic(seed)
  }

  /**
   * Seal a message to a device's Ed25519 public key (sealed box over the curve25519 conversion).
   *
   * @param {Uint8Array} publicKey
   * @param {Uint8Array} message
   * @returns {Uint8Array}
   */
  static seal(publicKey, message) {
    const curve = curveKey(publicKey)
    if (!curve) throw new Error('invalid public key')
    const sealed = b4a.allocUnsafe(message.byteLength + sodium.crypto_box_SEALBYTES)
    sodium.crypto_box_seal(sealed, message, curve)
    return sealed
  }

  /**
   * Whether a box can be sealed to this key: one that is no point on the curve holds no secret.
   *
   * @param {Uint8Array} publicKey
   * @returns {boolean}
   */
  static sealable(publicKey) {
    return curveKey(publicKey) !== null
  }

  /**
   * Generate a fresh Ed25519 keypair (for devices, writers, blind invites).
   *
   * @returns {KeyPair}
   */
  static randomKeyPair() {
    const publicKey = b4a.allocUnsafe(sodium.crypto_sign_PUBLICKEYBYTES)
    const secretKey = b4a.allocUnsafe(sodium.crypto_sign_SECRETKEYBYTES)
    sodium.crypto_sign_keypair(publicKey, secretKey)
    return { publicKey, secretKey, id: hid.encode(publicKey) }
  }

  /**
   * N bytes from a CSPRNG.
   *
   * @param {number} [length]
   * @returns {Uint8Array}
   */
  static randomBytes(length = 32) {
    const bytes = b4a.allocUnsafe(length)
    sodium.randombytes_buf(bytes)
    return bytes
  }
}
