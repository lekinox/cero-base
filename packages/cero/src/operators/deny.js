/**
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * Turn away a join waiting on a `confirm` invite. The joiner's `open` rejects with `DENIED`. On a
 * ring of `me.local.rings`, turn down the room's call: it stops ringing your devices, and goes on
 * for the others unless every member it rang turned it down before anyone answered.
 *
 * @param {Context} ctx
 * @param {{ id: string }} request  A row of `ctx.requests`, or the room's ring.
 * @param {string} [reason]
 * @returns {Promise<void>}
 */
export async function deny(ctx, request, reason = '') {
  const ring = request.id === ctx.id && ctx.entry.me.device.calls
  return ring ? ring.deny(ctx, reason) : ctx.pair.deny(request.id, reason)
}
