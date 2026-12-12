export type Context = import('../lib/types.js').Context;
/**
 * Quit a handle for good: its row reads `leaving`, then `left` once the handle holds it, and it closes.
 * On `me`, this device leaves you: it is out of your devices and its data is deleted; your last device cannot.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export declare function leave(ctx: Context): Promise<void>;
