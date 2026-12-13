import { CeroError } from '@cero-base/core/errors'
import { isOptions } from '@cero-base/core/utils'

/**
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {import('../lib/types.js').Ref} Ref
 * @typedef {{ name: string | null, id?: never, invite?: never } | { id: string, name?: never, invite?: never } | { invite: string, id?: never, name?: never }} OpenOpts
 */

export function selector(opts) {
  const keys = isOptions(opts) ? Object.keys(opts) : []
  if (keys.length === 1) {
    const [key] = keys
    const value = opts[key]
    if (key === 'name' && (value === null || typeof value === 'string')) return { name: value }
    if ((key === 'id' || key === 'invite') && typeof value === 'string' && value.trim()) {
      return { [key]: value }
    }
  }
  throw CeroError.INVALID('open: id, name or invite')
}

/**
 * Create with a name, reopen by id, or join by invite. A null name creates an unnamed space.
 *
 * @param {Ref} ref
 * @param {OpenOpts} opts
 * @returns {Promise<Context>}
 */
export async function open({ ctx, name: type }, opts) {
  return ctx.shared.enter(type, selector(opts))
}
