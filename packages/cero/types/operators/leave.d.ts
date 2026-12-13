export type Context = import('../lib/types.js').Context;
export declare const owners: WeakMap<WeakKey, any>;
export declare function erase(ctx: any, id: any): Promise<any>;
/**
 * Quit a handle for good: its row reads `leaving`, then `left` once the handle holds it, and it closes.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export declare function leave(ctx: Context): Promise<void>;
