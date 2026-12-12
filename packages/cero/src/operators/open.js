import { CeroError } from '@cero-base/core/errors'

/**
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {import('../lib/types.js').Ref} Ref
 */

function asked(given = {}) {
  const opts = typeof given === 'string' ? { invite: given } : given
  const keys = opts && typeof opts === 'object' ? Object.keys(opts) : null
  const [key = 'name'] = keys ?? []
  const known = keys?.length <= 1 && ['id', 'name', 'invite'].includes(key)
  if (known && (!(key in opts) || typeof opts[key] === 'string')) return opts
  throw CeroError.INVALID('open: id, name or invite')
}

/**
 * Open (or create / join / load) a child handle through a `handle`-kind ref.
 *
 * @param {Ref} ref
 * @param {string | { invite?: string, id?: string, name?: string } | undefined} [given]
 * @returns {Promise<Context>}  The resolved child handle.
 */
export async function open({ ctx, name: type }, given) {
  return ctx.shared.enter(type, asked(given))
}
