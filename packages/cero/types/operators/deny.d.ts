/**
 * @typedef {import('../lib/types.js').Context} Context
 */
export type Context = import('../lib/types.js').Context;
/**
 * Turn away a join waiting on a `confirm` invite. The joiner's `open` rejects with `DENIED`.
 *
 * @param {Context} ctx
 * @param {{ id: string }} request  A row of `ctx.requests`.
 * @param {string} [reason]
 * @returns {Promise<void>}
 */
export declare function deny(ctx: Context, request: {
    id: string;
}, reason?: string): Promise<void>;
