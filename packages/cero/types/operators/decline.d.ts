export declare function reason(opts?: {}): any;
export type Context = import('../lib/types.js').Context;
/**
 * @typedef {import('../lib/types.js').Context} Context
 */
/**
 * Turn away a join waiting on a `confirm` invite. The joiner's `open` rejects with `DENIED`.
 *
 * @param {Context} ctx
 * @param {{ id: string }} request  A row of `ctx.requests`.
 * @param {{ reason?: string }} [opts]
 * @returns {Promise<void>}
 */
export declare function decline(ctx: Context, request: {
    id: string;
}, opts?: {
    reason?: string;
}): Promise<void>;
