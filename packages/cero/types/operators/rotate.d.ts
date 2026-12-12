/**
 * @typedef {import('../lib/types.js').Context} Context
 */
export type Context = import('../lib/types.js').Context;
/**
 * Rotate a handle's key now: a new epoch sealed to its members, so one removed before it reads
 * nothing written after. Needs the remove permission. A removal by an admin or the owner rotates
 * it as it resolves; this is for any other time.
 *
 * @param {Context} ctx
 * @returns {Promise<{ epoch: number }>}
 */
export declare function rotate(ctx: Context): Promise<{
    epoch: number;
}>;
