export type Context = import('../lib/types.js').Context;
/**
 * @typedef {import('../lib/types.js').Context} Context
 */
/**
 * Commit the callback's writes together. Reads see committed rows.
 * Run in process or in the worker.
 *
 * @template T
 * @param {Context} ctx
 * @param {(batch: Context) => Promise<T> | T} fn
 * @returns {Promise<T>}
 */
export declare function tx<T>(ctx: Context, fn: (batch: Context) => Promise<T> | T): Promise<T>;
