import { CeroError } from '@cero-base/core/errors'
import { isOptions } from '@cero-base/core/utils'

/**
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {import('@cero-base/core/pairing').InviteOpts} InviteOpts
 */

/**
 * @overload
 * @param {Context} ctx
 * @param {InviteOpts & { from?: never }} [opts]
 * @returns {Promise<string>}
 */

/**
 * @overload
 * @param {Context} ctx
 * @param {InviteOpts & { from: Context | string, to: string }} opts
 * @returns {Promise<string | null>}
 */

/**
 * Mint an invite code into a handle. With `from`, a handle you and the member it is made `to` are
 * both in, nobody passes the code on: her devices find it in `from` while they have it open, join
 * on their own, and the handle shows up in her list. Taken back with `revoke`. With `from` it
 * rejects `DENIED` when you cannot write in `from`, `UNKNOWN` when she or none of her devices is in
 * `from`. Repeating a delivered invite for the same role returns null, including while the
 * member is joining or already in. A different role or unconfirmed delivery rejects with `INVALID`.
 *
 * @param {Context} ctx
 * @param {InviteOpts & { from?: Context | string }} [opts]
 * @returns {Promise<string | null>}
 */
export async function invite(ctx, opts) {
  if (opts !== undefined && !isOptions(opts)) throw CeroError.INVALID('invite options')
  const seating = opts?.from != null
  if (seating && ctx === ctx.entry.me) throw CeroError.INVALID('a device invite has no from')
  return ctx.pair.invite(opts)
}
