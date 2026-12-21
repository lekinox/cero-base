import { CeroError } from '@cero-base/core/errors'
import { isOptions } from '@cero-base/core/utils'

/**
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {import('@cero-base/core/pairing').InviteOpts} InviteOpts
 */

/**
 * @overload
 * @param {Context} ctx
 * @param {InviteOpts & { from?: never, nearby?: boolean }} [opts]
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
 * With `nearby`, the devices linked over Bluetooth are shown the code too, with the handle's name
 * and type, while the invite lives: one per handle, the newest. It takes `confirm`, so nobody it
 * reaches is in before a member accepts. A device invite is never shown.
 *
 * @param {Context} ctx
 * @param {InviteOpts & { from?: Context | string, nearby?: boolean }} [opts]
 * @returns {Promise<string | null>}
 */
export async function invite(ctx, opts) {
  if (opts !== undefined && !isOptions(opts)) throw CeroError.INVALID('invite options')
  const { nearby, ...rest } = opts ?? {}
  const { me } = ctx.entry
  if (rest.from != null && ctx === me) throw CeroError.INVALID('a device invite has no from')
  if (nearby && (nearby !== true || ctx === me || rest.confirm !== true)) {
    throw CeroError.INVALID('nearby: a handle, with confirm')
  }
  const code = await ctx.pair.invite(rest)
  if (nearby) await me.nearby.store.offer(ctx, code)
  return code
}

/**
 * Let in a join waiting on a `confirm` invite. `role` is the invite's by default, never above it.
 *
 * @param {Context} ctx
 * @param {{ id: string }} request  A row of `ctx.requests`.
 * @param {{ role?: string }} [opts]
 * @returns {Promise<void>}
 */
export const accept = async (ctx, request, opts) => ctx.pair.accept(request.id, opts)

export function reason(opts = {}) {
  if (!isOptions(opts) || (opts.reason !== undefined && typeof opts.reason !== 'string')) {
    throw CeroError.INVALID('expected { reason }')
  }
  return opts.reason ?? ''
}

/**
 * Turn away a join waiting on a `confirm` invite. The joiner's `open` rejects with `DENIED`.
 *
 * @param {Context} ctx
 * @param {{ id: string }} request  A row of `ctx.requests`.
 * @param {{ reason?: string }} [opts]
 * @returns {Promise<void>}
 */
export async function decline(ctx, request, opts) {
  if (!request?.id || request.rungAt !== undefined) {
    throw CeroError.INVALID('expected a join request')
  }
  return ctx.pair.deny(request.id, reason(opts))
}

/**
 * Kill an invite, for every member.
 *
 * @param {Context} ctx
 * @param {string} invite  The code `invite` returned, or the id its `invites` row holds.
 * @returns {Promise<boolean>}  Whether it was live.
 */
export const revoke = async (ctx, invite) => ctx.pair.revoke(invite)

/**
 * Give up a join still waiting for an answer, for good: it is not resumed on the next boot.
 *
 * @param {Context} ctx
 * @param {string} invite
 * @returns {Promise<boolean>}  Whether a join was waiting.
 */
export const cancel = async (ctx, invite) => ctx.entry.me.shared.cancel(invite)
