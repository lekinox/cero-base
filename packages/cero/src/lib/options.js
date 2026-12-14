import { CeroError } from '@cero-base/core/errors'
import { isOptions } from '@cero-base/core/utils'
import { onerror } from './log.js'

/**
 * @param {import('../index.js').CeroOpts} input
 * @returns {import('../index.js').CeroOpts & { identity: { words: 12 | 24 }, pairing: { timeout: number }, handles: { idle: number } }}
 */
export function settings(input) {
  const defaults = { name: null, isMobile: false, channel: null, bluetooth: {}, onerror }
  const { identity = {}, pairing = {}, handles = {} } = input
  if (!isOptions(identity)) throw CeroError.INVALID('identity options')
  if (!isOptions(pairing)) throw CeroError.INVALID('pairing options')
  if (!isOptions(handles)) throw CeroError.INVALID('handle options')
  const { words = 12 } = identity
  const { timeout = 30000 } = pairing
  const { idle = 16 } = handles
  if (words !== 12 && words !== 24) throw CeroError.INVALID('identity.words')
  if (!Number.isInteger(timeout) || timeout < 0 || timeout > 0x7fffffff) {
    throw CeroError.INVALID('pairing.timeout')
  }
  if (!Number.isSafeInteger(idle) || idle < 0) throw CeroError.INVALID('handles.idle')
  const options = Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined)
  )
  return { ...defaults, ...options, identity: { words }, pairing: { timeout }, handles: { idle } }
}
