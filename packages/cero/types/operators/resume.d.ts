/**
 * @typedef {import('../lib/types.js').Context} Context
 */
export type Context = import('../lib/types.js').Context;
/**
 * The app is back in the foreground: everything `suspend` paused resumes. On `me` only.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export declare function resume(ctx: Context): Promise<void>;
