/**
 * @typedef {import('../lib/types.js').Context} Context
 */
export type Context = import('../lib/types.js').Context;
/**
 * Give up a join still waiting for an answer, for good: it is not resumed on the next boot.
 *
 * @param {Context} ctx
 * @param {string} invite
 * @returns {Promise<boolean>}  Whether a join was waiting.
 */
export declare function cancel(ctx: Context, invite: string): Promise<boolean>;
