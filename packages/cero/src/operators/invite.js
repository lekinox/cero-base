import { CeroError } from '@cero-base/core/errors'
import { isOptions } from '@cero-base/core/utils'

/**
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * Mint an invite code into a handle. With `from`, a handle you and the member it is made `to` are
 * both in, nobody passes the code on: her devices find it in `from` while they have it open, join
 * on their own, and the handle shows up in her list. Taken back with `revoke`. With `from` it
 * rejects `DENIED` when you cannot write in `from`, `UNKNOWN` when she or none of her devices is in
 * `from`, `INVALID` when she is a member already or has one waiting.
 *
 * @param {Context} ctx
 * @param {import('@cero-base/core/pairing').InviteOpts & { from?: Context | string }} [opts]
 * @returns {Promise<string>}
 */
export async function invite(ctx, opts) {
  if (opts !== undefined && !isOptions(opts)) throw CeroError.INVALID('invite options')
  const seating = opts?.from != null
  if (seating && ctx === ctx.entry.me) throw CeroError.INVALID('a device invite has no from')
  return ctx.pair.invite(opts)
}
