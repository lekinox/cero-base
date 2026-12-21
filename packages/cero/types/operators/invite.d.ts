export type Context = import('../lib/types.js').Context;
export type InviteOpts = import('@cero-base/core/pairing').InviteOpts;
export declare function invite(ctx: Context, opts?: InviteOpts & {
    from?: never;
    nearby?: boolean;
}): Promise<string>;
export declare function invite(ctx: Context, opts: InviteOpts & {
    from: Context | string;
    to: string;
}): Promise<string | null>;
/**
 * Let in a join waiting on a `confirm` invite. `role` is the invite's by default, never above it.
 *
 * @param {Context} ctx
 * @param {{ id: string }} request  A row of `ctx.requests`.
 * @param {{ role?: string }} [opts]
 * @returns {Promise<void>}
 */
export declare const accept: (ctx: Context, request: {
    id: string;
}, opts?: {
    role?: string;
}) => Promise<void>;
export declare function reason(opts?: {}): any;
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
/**
 * Kill an invite, for every member.
 *
 * @param {Context} ctx
 * @param {string} invite  The code `invite` returned, or the id its `invites` row holds.
 * @returns {Promise<boolean>}  Whether it was live.
 */
export declare const revoke: (ctx: Context, invite: string) => Promise<boolean>;
/**
 * Give up a join still waiting for an answer, for good: it is not resumed on the next boot.
 *
 * @param {Context} ctx
 * @param {string} invite
 * @returns {Promise<boolean>}  Whether a join was waiting.
 */
export declare const cancel: (ctx: Context, invite: string) => Promise<boolean>;
