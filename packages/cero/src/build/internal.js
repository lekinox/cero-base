import { CeroError } from '@cero-base/core/errors'
import { COUNTERS, EPOCHS, REMOVALS, REFUSALS, SPENT, ASKS, PASSES } from '../lib/constants.js'
import * as schemas from './schemas.js'

// internal refs by scope; kind defaults to collection
export const { contract } = schemas

export const defs = {
  main: {
    members: { type: 'member' },
    devices: { type: 'device' },
    invites: { type: 'invite' },
    // the handles of one state, and a page of one type and state in list order, are read through them
    handles: { type: 'handle', indexes: { state: ['state'], type: ['type', 'state', 'index'] } },
    files: { type: 'file' },
    requests: { type: 'request' }
  },
  local: {
    master: { type: 'master', kind: 'single' },
    device: { type: 'device', kind: 'single' },
    keypair: { type: 'keypair', kind: 'single' },
    'handle-keypairs': { type: 'handle-keypair' },
    joins: { type: 'join' },
    inbox: { type: 'mail' },
    outbox: { type: 'mail' },
    environment: { type: 'environment', kind: 'single' },
    serving: { type: 'serving' },
    topics: { type: 'subscription' },
    told: { type: 'told', kind: 'single' },
    asks: { type: 'ask' }
  }
}

// the fields Cero writes on every collection row, ahead of the app's
export const base = [
  { name: 'id', type: 'string', required: true },
  { name: 'memberId', type: 'string', required: false },
  { name: 'index', type: 'uint', required: false },
  { name: 'createdAt', type: 'int', required: false },
  { name: 'updatedAt', type: 'int', required: false }
]

// computed on the device, never stored: `get` and `watch` read them like any other ref
const LIVE = {
  status: { type: 'status', kind: 'single' },
  nearby: { type: 'peer', root: true },
  topics: { type: 'topic', root: true }
}

/**
 * @typedef {import('../lib/spec.js').RefInfo} RefInfo
 * @typedef {{ prim: string, required?: boolean, array?: boolean, struct?: boolean }} FieldType  A `t` field, or with `struct` another type of the namespace.
 * @typedef {{ name: string, type: string, required: boolean, array?: boolean }} Column
 */

/**
 * @param {string} ns
 * @param {boolean} root
 * @returns {Record<string, RefInfo>}
 */
export function live(ns, root) {
  const out = {}
  for (const [name, def] of Object.entries(LIVE)) {
    if (def.root && !root) continue
    out[name] = {
      kind: def.kind || 'collection',
      internal: true,
      live: true,
      schema: `@${ns}/${def.type}`
    }
  }
  return out
}

// a DSL primitive is its hyperdb column type, except bytes (a buffer) and file (an id string)
const COLUMN = { bytes: 'buffer', file: 'string' }

/**
 * @param {Record<string, FieldType>} map
 * @param {string} [ns]  The namespace of a `struct` field's type.
 * @returns {Column[]}
 */
export function fields(map, ns) {
  return Object.entries(map).map(([name, m]) => ({
    name,
    type: m.struct ? `@${ns}/${m.prim}` : COLUMN[m.prim] || m.prim,
    required: m.required === true,
    ...(m.array && { array: true })
  }))
}

// a base field cannot be redeclared
function merge(type, base, extra) {
  if (!extra) return base
  const dup = Object.keys(extra).find((k) => k in base)
  if (dup) throw CeroError.INVALID(`'${dup}' is a base field of '${type}' and cannot be redeclared`)
  return { ...base, ...extra }
}

/**
 * @param {'main' | 'local' | 'rpc'} scope
 * @param {Record<string, Record<string, FieldType>>} [extend]
 * @param {string} [ns]
 * @returns {Array<{ name: string, compact: boolean, fields: Column[] }>}
 */
export function types(scope, extend = {}, ns) {
  return Object.entries(schemas[scope]).map(([name, base]) => ({
    name,
    compact: false,
    fields: fields(merge(name, base, extend[name]), ns)
  }))
}

/**
 * @param {string} ns
 * @param {'main' | 'local'} scope
 * @returns {Record<string, RefInfo & { path: string[] }>}
 */
export function refs(ns, scope) {
  return Object.fromEntries(
    Object.entries(defs[scope]).map(([name, def]) => [
      name,
      {
        kind: def.kind || 'collection',
        path: [name],
        internal: true,
        ...(scope === 'main' && declare({ verb: def.type }, schemas.main[def.type])),
        ...(def.indexes && { indexes: def.indexes }),
        schema: `@${ns}/${def.type}`
      }
    ])
  )
}

/**
 * Add `fields` to a ref: file ones resolve on read, required ones the RPC client fills on a set.
 *
 * @param {RefInfo} ref
 * @param {Record<string, FieldType>} fields
 * @returns {RefInfo}
 */
export function declare(ref, fields) {
  ref.fields = [...(ref.fields ?? []), ...Object.keys(fields)]
  for (const [name, m] of Object.entries(fields)) {
    if (m.prim === 'file') ref.files = [...(ref.files ?? []), name]
    if (m.required) ref.required = { ...ref.required, [name]: m.prim }
  }
  return ref
}

/**
 * @param {string} ns
 * @param {'main' | 'local'} scope
 * @returns {Array<{ name: string, schema: string, key: string[] }>}
 */
// frozen once an app ships: collections number by position, so a new one goes after the app's
export function collections(ns, scope) {
  const out = Object.entries(defs[scope]).map(([name, def]) => ({
    name,
    schema: `@${ns}/${def.type}`,
    key: def.kind === 'single' ? [] : ['id']
  }))
  if (scope === 'main') {
    out.push({ name: COUNTERS, schema: `@${ns}/counter`, key: ['name'] })
    out.push({ name: EPOCHS, schema: `@${ns}/epoch`, key: ['epoch'] })
    out.push({ name: REMOVALS, schema: `@${ns}/removal`, key: ['id'] })
    out.push({ name: REFUSALS, schema: `@${ns}/refusal`, key: ['id'] })
    out.push({ name: SPENT, schema: `@${ns}/spent`, key: ['id'] })
  }
  return out
}

/**
 * @param {string} ns
 * @returns {Array<{ name: string, schema: string, key: string[] }>}
 */
// collections cero added once apps shipped: numbered after the app's collections and indexes, so
// a new spec gives each of those the id an older release gave it
export function added(ns) {
  return [
    { name: ASKS, schema: `@${ns}/owed`, key: ['id'] },
    { name: PASSES, schema: `@${ns}/pass`, key: ['id'] }
  ]
}

/**
 * @param {string} ns
 * @param {'main' | 'local'} scope
 * @returns {Array<{ name: string, collection: string, key: string[] }>}
 */
export function indexes(ns, scope) {
  return Object.entries(defs[scope]).flatMap(([name, def]) =>
    Object.entries(def.indexes || {}).map(([idx, key]) => ({
      name: `${name}-${idx}`,
      collection: `@${ns}/${name}`,
      key
    }))
  )
}

/**
 * @param {string} ns
 * @returns {Array<{ name: string, requestType: string }>}
 */
// a route keeps the id a built spec gave it, and one added here takes the next free id there
export function dispatches(ns) {
  return [
    { name: 'add-writer', requestType: `@${ns}/writer` },
    { name: 'del-writer', requestType: `@${ns}/writer` },
    ...Object.values(defs.main).flatMap(({ type }) => [
      { name: `add-${type}`, requestType: `@${ns}/${type}` },
      { name: `set-${type}`, requestType: `@${ns}/${type}` },
      { name: `del-${type}`, requestType: `@${ns}/del-by-id` }
    ]),
    { name: 'join', requestType: `@${ns}/join` },
    { name: 'accept', requestType: `@${ns}/accept` },
    { name: 'deny', requestType: `@${ns}/deny` },
    { name: 'rotate-key', requestType: `@${ns}/epoch` },
    { name: 'del-refusal', requestType: `@${ns}/del-by-id` }
  ]
}

/**
 * @param {string} ns
 * @returns {Array<{ name: string, requestType: string }>}
 */
// routes cero added once apps shipped: numbered after the app's, so a new spec gives the app's
// routes the ids an older release gave them
export function appended(ns) {
  return [
    { name: 'upgrade', requestType: `@${ns}/upgrade` },
    { name: 'revoke', requestType: `@${ns}/revoke` },
    { name: 'ask-key', requestType: `@${ns}/owed` },
    { name: 'del-owed', requestType: `@${ns}/del-by-id` },
    { name: 'cancel-join', requestType: `@${ns}/del-by-id` },
    { name: 'add-pass', requestType: `@${ns}/pass` },
    { name: 'del-pass', requestType: `@${ns}/del-by-id` }
  ]
}

/**
 * The names Cero takes in a scope, which an app ref would shadow: its refs and collections, its
 * types and its routes.
 *
 * @param {string} ns
 * @param {'main' | 'local'} scope
 * @param {boolean} root
 * @returns {{ refs: Set<string>, types: Set<string>, routes: Set<string> }}
 */
export function reserved(ns, scope, root) {
  const main = scope === 'main'
  return {
    refs: new Set([
      ...collections(ns, scope).map((c) => c.name),
      ...(main ? added(ns) : []).map((c) => c.name),
      ...Object.keys(main ? live(ns, root) : {})
    ]),
    types: new Set(Object.keys({ ...schemas[scope], ...(main && schemas.rpc) })),
    routes: new Set(main ? [...dispatches(ns), ...appended(ns)].map((d) => d.name) : [])
  }
}

// hrpc commands: name, request type, response type, streaming response
const COMMANDS = [
  ['init', 'req-empty', 'res-identity'],
  ['restore', 'req-restore', 'res-identity'],
  ['errors', 'req-empty', 'res-error', true],
  ['add-row', 'req-row', 'res-data'],
  ['add-file', 'req-add-file', 'res-data'],
  ['set', 'req-row', 'res-data'],
  ['get', 'req-query', 'res-rows'],
  ['del', 'req-id', 'res-ok'],
  ['watch', 'req-query', 'res-rows', true],
  ['call', 'req-call', 'res-data'],
  ['add-handle', 'req-row', 'res-handle'],
  ['open-handle', 'req-open', 'res-handle'],
  ['join', 'req-join', 'res-handle'],
  ['close-handle', 'req-handle', 'res-ok'],
  // not a verb: it ends the handle on both sides
  ['leave', 'req-handle', 'res-ok'],
  ['verb', 'req-verb', 'res-data'],
  ['link', 'req-link', 'res-link', true]
]

/**
 * @param {string} ns
 * @returns {Array<{ name: string, request: { name: string }, response: { name: string, stream?: boolean } }>}
 */
export function commands(ns) {
  return COMMANDS.map(([name, req, res, stream]) => ({
    name,
    request: { name: `@${ns}/${req}` },
    response: { name: `@${ns}/${res}`, ...(stream && { stream }) }
  }))
}
