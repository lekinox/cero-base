import { column } from '../lib/rows.js'
import { CeroError } from '@cero-base/core/errors'

/**
 * @typedef {import('../lib/types.js').Ref} Ref
 */

/**
 * Whether a handle has turned on a collection, a single or an action, or a field of one with
 * `field`. What a release holds back with `t.later` turns on once the handle's `status.version`
 * reaches the release that brought it; until then a write naming it fails with `UNSUPPORTED`.
 *
 * @param {Ref} ref  A ref of the root or of an open handle (`room.notes`).
 * @param {string} [field]
 * @returns {Promise<boolean>}
 */
export async function supports({ name, store, type }, field) {
  if (type || !store?.meta) throw CeroError.INVALID('supports takes an open ref')
  const info = store.meta.refs[name]
  field = column(info, field)
  const fields = store.meta.since?.types[info.schema] ?? {}
  if (field !== undefined && !(field in fields)) {
    throw CeroError.UNKNOWN('field', `${name}.${field}`)
  }
  const version = await store.dispatcher.version(store.view)
  return Math.max(info.since ?? 0, fields[field] ?? 0) <= version
}
