/**
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * Let in a join waiting on a `confirm` invite. `role` is the invite's by default, never above it.
 *
 * @param {Context} ctx
 * @param {{ id: string }} request  A row of `ctx.requests`.
 * @param {{ role?: string }} [opts]
 * @returns {Promise<void>}
 */
export async function accept(ctx, request, opts) {
  return ctx.pair.accept(request.id, opts)
}
