import { CeroError } from '@cero-base/core/errors'

/**
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * A push the platform delivered, as bytes: the handle it is about and the ref the write was on,
 * verified against this device's own data, or `null` for a forged one or one about no handle here.
 *
 * @param {Context} ctx
 * @param {Uint8Array} payload
 * @returns {Promise<{ id: string, type: string, name: string | null, newer: boolean, ref: string | null, row: object | null } | null>}
 */
export async function receive(ctx, payload) {
  if (!ctx.topics) throw CeroError.INVALID('receive is on me')
  return ctx.topics.store.read(payload)
}
