import { isOptions } from '@cero-base/core/utils'
import { CeroError } from '@cero-base/core/errors'

export function reason(opts = {}) {
  if (!isOptions(opts) || (opts.reason !== undefined && typeof opts.reason !== 'string')) {
    throw CeroError.INVALID('expected { reason }')
  }
  return opts.reason ?? ''
}

/**
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * Turn away a join waiting on a `confirm` invite. The joiner's `open` rejects with `DENIED`.
 *
 * @param {Context} ctx
 * @param {{ id: string }} request  A row of `ctx.requests`.
 * @param {{ reason?: string }} [opts]
 * @returns {Promise<void>}
 */
export async function decline(ctx, request, opts) {
  if (!request?.id || request.rungAt !== undefined) {
    throw CeroError.INVALID('expected a join request')
  }
  return ctx.pair.deny(request.id, reason(opts))
}
