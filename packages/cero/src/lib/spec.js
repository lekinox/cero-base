import { CeroError } from '@cero-base/core/errors'
import { isOptions } from '@cero-base/core/utils'
import { RULES } from './constants.js'

/**
 * Re-export of the schema DSL (`t`) from `@cero-base/core/schema`,
 * so cero apps can describe their tables without pulling in the core package directly.
 */
export { t } from '@cero-base/core/schema'

/**
 * @typedef {object} RefInfo  One entry of a spec's `meta.refs`.
 * @property {'single' | 'collection' | 'action' | 'handle'} [kind]
 * @property {string} [schema]
 * @property {string} [type]      The handle type a `handle` ref opens.
 * @property {boolean} [authored] A shared collection whose writers are recorded at apply.
 * @property {boolean} [internal] A builtin: members, devices, files and the like.
 * @property {boolean} [live]     Computed on the device, never stored: status, nearby, logs, topics.
 * @property {string[]} [fields]  The declared fields, in schema order.
 * @property {Record<string, string>} [required]  The required fields and their types.
 * @property {string[]} [files]   The fields holding file ids.
 * @property {string} [verb]
 * @property {boolean} [push]    Whether a write to this ref pushes a notification.
 * @property {number} [since]     The contract that brought it, 0 for one the spec had when its history began.
 *
 * @typedef {object} SpecMeta
 * @property {string} [signature] Identifies the spec shared by a UI and its worker.
 * @property {string[]} [operators] App functions available to the UI.
 * @property {string} [ns]
 * @property {string} [type]     The handle type, on a handle's spec.
 * @property {number} [version]
 * @property {number} [rules]    What a write means to Cero, raised by a release that changes it.
 * @property {number} [start]    The contract the spec's history begins at.
 * @property {number} [target]   The contract this build asks databases to use.
 * @property {{ routes: Record<string, number>, types: Record<string, Record<string, number>> }} [since]  The contract that brought each route, and each field of each stored type, by full name.
 * @property {Record<string, number>} [encoding]  The schema version to encode with as of each contract.
 * @property {Record<string, RefInfo>} refs
 * @property {{ refs: Record<string, RefInfo> }} [local]
 * @property {Record<string, SpecMeta>} [handles]
 *
 * @typedef {Record<string, (ctx: import('./types.js').Context, ...args: any[]) => any>} Operators
 * @typedef {import('@cero-base/core/rpc').Spec & {
 *   meta: SpecMeta,
 *   database?: object,
 *   dispatch?: object,
 *   local?: { database: object, schema: object, meta: SpecMeta, codec?: import('@cero-base/core/rpc').Codec },
 *   extensions?: import('../extensions/index.js').Extension[] | null,
 *   operators?: Operators,
 *   handles?: Record<string, Spec>
 * }} Spec  What `build` writes and `cero()` opens.
 *
 * @typedef {import('@cero-base/core/database').Row} Row
 */

export function operatorNames(operators) {
  if (!isOptions(operators)) throw CeroError.INVALID('operators must be an object')
  const names = Object.keys(operators).sort()
  for (const name of names) {
    if (
      !/^[a-zA-Z]\w*$/.test(name) ||
      name in Object.prototype ||
      name === 'then' ||
      name === 'prototype'
    ) {
      throw CeroError.INVALID('operator name: ' + name)
    }
    if (typeof Object.getOwnPropertyDescriptor(operators, name).value !== 'function') {
      throw CeroError.INVALID('operator function: ' + name)
    }
  }
  return names
}

export function bindOperators(spec, operators = spec?.operators) {
  const expected = spec?.meta?.operators ?? []
  if (!expected.length && operators === undefined) return
  const names = operatorNames(operators)
  if (names.length !== expected.length || names.some((name, i) => name !== expected[i])) {
    throw CeroError.INVALID('operators do not match spec')
  }
  return Object.freeze({ ...operators })
}

// the local table added last: a spec without it was built by an older Cero
const NEWEST = 'offers'

export function checkSpec(spec) {
  if (!spec) throw CeroError.REQUIRED('spec')
  if (!spec.local || !spec.database) throw CeroError.INVALID('spec not built')
  if ((spec.meta?.rules ?? 0) < RULES || !spec.local.meta?.refs?.[NEWEST]) {
    throw CeroError.INVALID('rebuild the spec')
  }
}
