/**
 * @typedef {import('../lib/types.js').Context} Context
 */
export type Context = import('../lib/types.js').Context;
/**
 * Reveal the recovery phrase.
 *
 * @param {Context} ctx
 * @returns {Promise<string>}
 */
export declare function phrase(ctx: Context): Promise<string>;
