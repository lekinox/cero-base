import { CeroError } from '@cero-base/core/errors'
import { profileSync, handleSync } from './sync.js'
import { pulse } from './pulse.js'
import { calls } from './calls.js'
import { t } from '../lib/spec.js'
import * as operators from '../operators/shared.js'

/**
 * @typedef {object} Extension
 * @property {string} [name]
 * @property {Record<string, object> | ((types: string[]) => Record<string, object>)} [schema]  Refs to add, or `t.extend` on a builtin, nested by handle type like the app schema; a function gets the app's handle types and returns them.
 * @property {(me: import('../lib/types.js').Context) => void | (() => void) | Promise<void | (() => void)>} [setup]  Runs before you open; a returned function runs on close.
 * @property {(ctx: import('../lib/types.js').Context) => void | (() => void)} [open]  Runs for each handle as it opens here; a returned function runs as it closes.
 */
const bundled = [profileSync(), handleSync()]

/**
 * Mirror the profile to memberships, or room profiles to the list of handles.
 * @param {'profile' | 'handles'} target
 * @param {{ fields?: Record<string, object> }} [opts]
 * @returns {Extension}
 */
function sync(target, opts) {
  if (target === 'profile') return profileSync(opts)
  if (target === 'handles') return handleSync(opts)
  throw CeroError.INVALID('sync takes profile or handles')
}

/**
 * The list given, else the list the spec carries, else the bundled two. A bare function is `{ setup }`.
 *
 * @param {import('../lib/spec.js').Spec | null} spec
 * @param {Array<Extension | Extension['setup']>} [given]
 * @returns {Extension[]}
 */
function extensionsOf(spec, given) {
  const list = given ?? spec?.extensions
  if (list === null) throw CeroError.INVALID('extensions not in the spec')
  return (list ?? bundled).map((e) => (typeof e === 'function' ? { setup: e } : e))
}

const cero = { t, ...operators }

export * from '../operators/shared.js'
export { bundled, extensionsOf, sync, pulse, calls, t, cero }
