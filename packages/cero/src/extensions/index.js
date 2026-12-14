import { CeroError } from '@cero-base/core/errors'
import { profileSync, handleSync } from './sync.js'
import { pulse } from './pulse.js'
import { calls } from './calls.js'
import { t } from '../lib/spec.js'
import * as operators from '../operators/shared.js'

/**
 * @typedef {import('../lib/types.js').Ref} Ref
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {import('../lib/types.js').Row} Row
 * @typedef {import('../lib/types.js').SingleResult} SingleResult
 * @typedef {import('../lib/types.js').ListResult} ListResult
 * @typedef {import('../lib/types.js').HookContext} HookContext
 * @typedef {import('../calls/line.js').Line} Line
 * @typedef {void | (() => void | Promise<void>) | { close: () => void | Promise<void> }} Cleanup
 * @typedef {(ctx: Context) => Cleanup | Promise<Cleanup>} Start
 * @typedef {object} Extension
 * @property {string} [name]
 * @property {Record<string, object> | ((types: string[]) => Record<string, object>)} [schema]  Refs to add, or `t.extend` on a builtin, nested by handle type like the app schema; a function gets the app's handle types and returns them.
 * @property {Start} [setup] Runs once for the identity. Its cleanup runs on close.
 * @property {Start} [open] Runs for each handle. Its cleanup runs when the handle closes.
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
  if (!Array.isArray(list ?? bundled)) throw CeroError.INVALID('extensions must be an array')
  const names = new Set()
  return (list ?? bundled).map((entry) => {
    const ext = typeof entry === 'function' ? { setup: entry } : entry
    if (!ext || typeof ext !== 'object' || Array.isArray(ext)) throw CeroError.INVALID('extension')
    const { name } = ext
    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim()) throw CeroError.INVALID('extension name')
      if (names.has(name)) throw CeroError.INVALID('duplicate extension ' + name)
      names.add(name)
    }
    for (const key of ['setup', 'open']) {
      if (key in ext && typeof ext[key] !== 'function') throw CeroError.INVALID('extension ' + key)
    }
    return ext
  })
}

const cero = { t, ...operators }

export * from '../operators/shared.js'
export { operatorsOf } from '../operators/routed.js'
export { bundled, extensionsOf, sync, pulse, calls, t, cero }
