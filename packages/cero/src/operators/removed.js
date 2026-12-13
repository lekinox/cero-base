/**
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * Whether a member is out of a handle for good, as this device has seen it: `'removed'` by another
 * member, `'left'` on her own, or null while she is a member, never was one, or her going has not
 * reached this device. Someone let in again after is a member: null.
 *
 * @param {Context} ctx
 * @param {string} id  The member's id.
 * @returns {Promise<'removed' | 'left' | null>}
 */
export async function removed(ctx, id) {
  const { status } = (await ctx.database.getMember(id)) ?? {}
  return status === 'removed' || status === 'left' ? status : null
}
