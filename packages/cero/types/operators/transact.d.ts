export type Context = import('../lib/types.js').Context;
/**
 * @typedef {import('../lib/types.js').Context} Context
 */
/**
 * Write atomically: every write `fn` makes through `tx`, the context it is handed, lands as one
 * batch, or none does. Reads through `tx` see the handle as it was before the batch. Not available
 * over RPC.
 *
 * @template T
 * @param {Context} ctx
 * @param {(tx: Context) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export declare function transact<T>(ctx: Context, fn: (tx: Context) => Promise<T>): Promise<T>;
