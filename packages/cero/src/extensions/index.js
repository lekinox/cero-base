import { CeroError } from '@cero-base/core/errors'
import { profileSync, handleSync } from './sync.js'
import { pulse } from './pulse.js'
import { calls } from './calls.js'
import { t, schema } from '../lib/spec.js'
import * as operators from '../operators/shared.js'

/**
 * @typedef {import('../lib/types.js').Ref} Ref
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {import('../lib/types.js').Row} Row
 * @typedef {import('../lib/types.js').SingleResult} SingleResult
 * @typedef {import('../lib/types.js').ListResult} ListResult
 * @typedef {import('../lib/types.js').HookContext} HookContext
 * @typedef {import('../calls/line.js').Line} Line
 */

/**
 * @typedef {object} Extension
 * @property {string} [name]
 * @property {Record<string, object> | ((types: string[]) => Record<string, object>)} [schema]  Refs to add, or `t.extend` on a builtin, nested by handle type like the app schema; a function gets the app's handle types and returns them.
 * @property {(me: import('../lib/types.js').Context) => void | (() => void) | Promise<void | (() => void)>} [setup]  Runs before you open; a returned function runs on close.
 * @property {(ctx: import('../lib/types.js').Context) => void | (() => void)} [open]  Runs for each handle as it opens here; a returned function runs as it closes.
 */
const bundled = [profileSync(), handleSync()]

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

const cero = { t, schema, ...operators }

export * from '../operators/shared.js'
export { bundled, extensionsOf, profileSync, handleSync, pulse, calls, t, schema, cero }
