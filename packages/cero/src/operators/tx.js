import { CeroError } from '@cero-base/core/errors'

/**
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * Commit the callback's writes together. Reads see committed rows.
 * Run in process or in the worker.
 *
 * @template T
 * @param {Context} ctx
 * @param {(batch: Context) => Promise<T> | T} fn
 * @returns {Promise<T>}
 */
export async function tx(ctx, fn) {
  if (typeof fn !== 'function' || !fn.length) throw CeroError.INVALID('fn takes the batch')
  return ctx.database.tx((batch) => fn(ctx.over(batch)))
}
