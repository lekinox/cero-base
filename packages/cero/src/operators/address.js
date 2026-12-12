import { Mail } from '../lib/mail.js'

/**
 * The address a secret owns: share it, anyone can send to it, only the secret opens.
 *
 * @param {Uint8Array} secret
 * @returns {string}
 */
export function address(secret) {
  return Mail.getAddress(secret)
}
