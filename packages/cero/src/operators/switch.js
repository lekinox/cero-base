import { CeroError } from '@cero-base/core/errors'
import { isOptions } from '@cero-base/core/utils'

/**
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {{ phrase: string, invite?: never } | { invite: string, phrase?: never, onpairing?: (id: string) => void }} SwitchOpts
 */

export function credentials({ phrase, invite }, required = false) {
  if (required && phrase == null && invite == null) throw CeroError.REQUIRED('phrase or invite')
  if (phrase != null && invite != null) throw CeroError.INVALID('choose a phrase or an invite')
  if (phrase != null && typeof phrase !== 'string') {
    throw CeroError.INVALID('expected a BIP-39 phrase')
  }
  if (phrase != null && !phrase.trim()) throw CeroError.REQUIRED('phrase')
  if (invite != null && (typeof invite !== 'string' || !invite.trim())) {
    throw CeroError.REQUIRED('invite')
  }
}

/**
 * Replace the identity on this device. A successful switch deletes the previous local store.
 * A failed switch preserves it. The current identity's phrase returns the same root.
 *
 * @param {Context} me
 * @param {SwitchOpts} opts
 * @returns {Promise<import('../lib/types.js').Root>}
 */
export async function change(me, opts) {
  if (!me?.swap || !isOptions(opts)) throw CeroError.INVALID('switch takes me and options')
  const { phrase, invite, onpairing } = opts
  credentials(opts, true)
  if (phrase != null) return me.swap({ phrase })
  return me.swap({ invite, onpairing, replyTimeout: 0 })
}
