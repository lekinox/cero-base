/**
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * Give up a join still waiting for an answer, for good: it is not resumed on the next boot.
 *
 * @param {Context} ctx
 * @param {string} invite
 * @returns {Promise<boolean>}  Whether a join was waiting.
 */
export async function cancel(ctx, invite) {
  return ctx.entry.me.shared.cancel(invite)
}
