/**
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * Kill an invite, for every member.
 *
 * @param {Context} ctx
 * @param {string} invite  The code `invite` returned, or the id its `invites` row holds.
 * @returns {Promise<boolean>}  Whether it was live.
 */
export async function revoke(ctx, invite) {
  return ctx.pair.revoke(invite)
}
