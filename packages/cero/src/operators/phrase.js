/**
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * Reveal the recovery phrase.
 *
 * @param {Context} ctx
 * @returns {Promise<string>}
 */
export async function phrase(ctx) {
  return ctx.identity.toPhrase()
}
