export type Context = import('../lib/types.js').Context;
/**
 * @typedef {import('../lib/types.js').Context} Context
 */
/**
 * A push the platform delivered, as bytes: the handle it is about and the ref the write was on,
 * verified against this device's own data, or `null` for a forged one or one about no handle here.
 *
 * @param {Context} ctx
 * @param {Uint8Array} payload
 * @returns {Promise<{ id: string, type: string, name: string | null, newer: boolean, ref: string | null, row: object | null } | null>}
 */
export declare function receive(ctx: Context, payload: Uint8Array): Promise<{
    id: string;
    type: string;
    name: string | null;
    newer: boolean;
    ref: string | null;
    row: object | null;
} | null>;
