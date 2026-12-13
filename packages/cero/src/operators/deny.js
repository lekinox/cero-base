/**
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * Turn away a join waiting on a `confirm` invite. The joiner's `open` rejects with `DENIED`.
 *
 * @param {Context} ctx
 * @param {{ id: string }} request  A row of `ctx.requests`.
 * @param {string} [reason]
 * @returns {Promise<void>}
 */
export async function deny(ctx, request, reason = '') {
  return ctx.pair.deny(request.id, reason)
}
