/**
 * @typedef {import('../lib/types.js').Context} Context
 */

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
export async function discover(ctx, on = true, opts) {
  return ctx.entry.me.device.nearby(on, opts)
}
