import { CeroError } from '@cero-base/core/errors'

/**
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * Switch this device to the identity of a recovery phrase. That identity opens beside `me` and
 * recovers from a device of it; once it has opened, `me` closes and its data is deleted. A failure
 * leaves `me` as it was, and the phrase of `me`'s own identity resolves `me`.
 *
 * @param {Context} ctx  The root to restore.
 * @param {string} phrase  The identity's BIP-39 phrase, as `cero.phrase(me)` gives it.
 * @returns {Promise<Context>}  You, on this device.
 */
export async function restore(ctx, phrase) {
  if (!ctx?.swap) throw CeroError.INVALID('restore is on me')
  if (!phrase) throw CeroError.REQUIRED('phrase')
  return ctx.swap({ phrase })
}
