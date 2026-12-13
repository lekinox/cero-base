export type Context = import('../lib/types.js').Context;
export declare const owners: WeakMap<WeakKey, any>;
export declare function erase(ctx: any, id: any): Promise<any>;
/**
 * Quit a handle for good: its status becomes `cero.STATUS.LEAVING` until the leave is recorded.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export declare function leave(ctx: Context): Promise<void>;
