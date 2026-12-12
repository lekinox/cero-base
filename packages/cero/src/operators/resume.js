/**
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * The app is back in the foreground: everything `suspend` paused resumes. On `me` only.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export async function resume(ctx) {
  return ctx.device && ctx.resume()
}
