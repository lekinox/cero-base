import b4a from 'b4a'
import crypto from 'hypercore-crypto'
import { CeroError } from '../lib/errors.js'

const NS = b4a.from('cero/mailbox')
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
