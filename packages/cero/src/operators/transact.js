import { CeroError } from '@cero-base/core/errors'

/**
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * Write atomically: every write `fn` makes through `tx`, the context it is handed, lands as one
 * batch, or none does. Reads through `tx` see the handle as it was before the batch. Not available
 * over RPC.
 *
 * @template T
 * @param {Context} ctx
 * @param {(tx: Context) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function transact(ctx, fn) {
  if (fn.length === 0) throw CeroError.INVALID('fn takes the batch')
  return ctx.database.tx((batch) => fn(ctx.over(batch)))
}
