/**
 * @typedef {import('../lib/types.js').Context} Context
 */
export type Context = import('../lib/types.js').Context;
/**
 * Mark a handle as the one in use: it ranks first on the swarm, searching and announcing. Handles are
 * otherwise ranked by their last update. With `on` false it is in use no more.
 *
 * @param {Context} ctx
 * @param {boolean} [on]
 * @returns {Promise<void>}
 */
export declare function activate(ctx: Context, on?: boolean): Promise<void>;
