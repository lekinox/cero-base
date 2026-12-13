/**
 * @typedef {import('../lib/types.js').Context} Context
 */
export type Context = import('../lib/types.js').Context;
/**
 * Turn the device's Bluetooth radio on or off, on `opts.topic` or else the default topic: the one
 * `cero()` opened with, or the channel's own. On, it links with the devices in range on the same
 * channel and topic, and everything syncs and joins over those links as over the internet.
 * Nothing is stored: the app sets it at every start.
 *
 * @param {Context} ctx
 * @param {boolean} [on]
 * @param {{ topic?: string }} [opts]
 * @returns {Promise<void>}
 */
export declare function discover(ctx: Context, on?: boolean, opts?: {
    topic?: string;
}): Promise<void>;
