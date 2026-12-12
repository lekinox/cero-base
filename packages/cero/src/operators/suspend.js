/**
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * The app goes to the background: networking, storage and the Bluetooth radio pause together,
 * and every context reports `status.suspended`. On `me` only.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export async function suspend(ctx) {
  return ctx.device && ctx.suspend()
}
