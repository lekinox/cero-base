export type Context = import('../lib/types.js').Context;
/**
 * @typedef {import('../lib/types.js').Context} Context
 */
/**
 * Mint an invite code into a handle. With `from`, a handle you and the member it is made `to` are
 * both in, nobody passes the code on: her devices find it in `from` while they have it open, join
 * on their own, and the handle shows up in her list. Taken back with `revoke`. With `from` it
 * rejects `DENIED` when you cannot write in `from`, `UNKNOWN` when she or none of her devices is in
 * `from`, `INVALID` when she is a member already or has one waiting.
 *
 * @param {Context} ctx
 * @param {import('@cero-base/core/pairing').InviteOpts & { from?: Context | string }} [opts]
 * @returns {Promise<string>}
 */
export declare function invite(ctx: Context, opts?: import('@cero-base/core/pairing').InviteOpts & {
    from?: Context | string;
}): Promise<string>;
