/**
 * @typedef {import('../lib/types.js').Context} Context
 */
export type Context = import('../lib/types.js').Context;
/**
 * Kill an invite, for every member.
 *
 * @param {Context} ctx
 * @param {string} invite  The code `invite` returned, or the id its `invites` row holds.
 * @returns {Promise<boolean>}  Whether it was live.
 */
export declare function revoke(ctx: Context, invite: string): Promise<boolean>;
