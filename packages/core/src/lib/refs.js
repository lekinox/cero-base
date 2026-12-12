import { COLLECTION, SINGLE } from './constants.js'
import { CeroError } from './errors.js'
import { genId } from './ids.js'
import { checkRequired, stamp } from './utils.js'

/**
 * @typedef {{ name: string, kind: string, verb: string, col: string, meta: { kind?: string, verb?: string } }} Ref
 */

/**
 * @param {string} ns
 * @param {Record<string, { kind?: string, verb?: string }>} refs
 * @returns {Map<string, Ref>}
 */
export function buildRefs(ns, refs) {
  const byName = new Map()
  for (const [name, meta] of Object.entries(refs)) {
    byName.set(name, {
      name,
      kind: meta.kind || COLLECTION,
      verb: meta.verb || name,
      col: `@${ns}/${name}`,
      meta
    })
  }
  return byName
}

/**
 * @param {Map<string, Ref>} byName
 * @param {string} name
 * @returns {Ref}
 */
export function resolveRef(byName, name) {
  if (typeof name !== 'string' || !name) throw CeroError.INVALID('name must be a non-empty string')
  const ref = byName.get(name)
  if (!ref) throw CeroError.UNKNOWN('ref', name)
  return ref
}

/**
 * Both stores merge against the last row and keep the timestamp of its first insert.
 * @param {Ref} ref
 * @param {Record<string, unknown>} row
 * @param {Record<string, unknown> | null} existing
 * @param {boolean} merge
 */
export function prepareRow(ref, row, existing, merge) {
  const base = merge ? { ...existing, ...row } : { ...row, id: row.id || genId() }
  if (ref.kind === COLLECTION && !base.id) base.id = genId()
  const stored = ref.kind === SINGLE ? base : stamp(base, existing?.createdAt)
  checkRequired(ref.name, ref.meta, stored)
  return stored
}
