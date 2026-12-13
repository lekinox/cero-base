/**
 * @typedef {import('../lib/types.js').Context} Context
 */
export type Context = import('../lib/types.js').Context;
/**
 * Whether a member is out of a handle for good, as this device has seen it: removed by another
 * member, or left. False for a member, for someone who never was one, before the news reaches this
 * device, and for someone let in again.
 *
 * @param {Context} ctx
 * @param {string} id  The member's id.
 * @returns {Promise<boolean>}
 */
export declare function isRemoved(ctx: Context, id: string): Promise<boolean>;
