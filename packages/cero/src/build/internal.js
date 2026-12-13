import { CeroError } from '@cero-base/core/errors'
import { COUNTERS, EPOCHS, REMOVALS, REFUSALS, SPENT, ASKS, PASSES } from '../lib/constants.js'
import { t } from '../lib/spec.js'
import * as schemas from './schemas.js'

// internal refs by scope; kind defaults to collection
export const { contract } = schemas

export const DEFS = {
  main: {
    members: { type: 'member' },
    devices: { type: 'device' },
    invites: { type: 'invite' },
    // the handles of one status, and a page of one type and status in list order, are read through them
    handles: { type: 'handle', indexes: { status: ['status'], type: ['type', 'status', 'index'] } },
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
    asks: { type: 'ask' },
    'pending-tasks': { type: 'pending-task' }
  }
}

// a DSL primitive is its hyperdb column type, except bytes (a buffer) and file (an id string)
const COLUMN = { bytes: 'buffer', file: 'string' }

export const BASE = fields({
  id: t.required(t.string),
  index: t.uint,
  createdAt: t.int,
  updatedAt: t.int
})
export const ACTORS = fields({ createdBy: t.string, updatedBy: t.string })

// These tables have no public refs.
const PRIVATE = {
  [COUNTERS]: { type: 'counter', key: ['name'] },
  [EPOCHS]: { type: 'epoch', key: ['epoch'] },
  [REMOVALS]: { type: 'removal' },
  [REFUSALS]: { type: 'refusal' },
  [SPENT]: { type: 'spent' },
  [ASKS]: { type: 'owed' },
  [PASSES]: { type: 'pass' }
}

/**
 * @typedef {import('../lib/spec.js').RefInfo} RefInfo
 * @typedef {{ prim: string, required?: boolean, array?: boolean }} FieldType  A `t` field.
 * @typedef {{ name: string, type: string, required: boolean, array?: boolean }} Column
 */

/**
 * @param {string} ns
 * @param {boolean} root
 * @returns {Record<string, RefInfo>}
 */
function live(ns, root) {
  const ref = (type, kind = 'collection') => ({
    kind,
    internal: true,
    live: true,
    schema: `@${ns}/${type}`
  })
  const out = { status: ref('status', 'single') }
  if (root) Object.assign(out, { nearby: ref('peer'), logs: ref('log'), topics: ref('topic') })
  return out
}

/**
 * @param {Record<string, FieldType>} map
 * @returns {Column[]}
 */
export function fields(map) {
  return Object.entries(map).map(([name, m]) => ({
    name,
    type: COLUMN[m.prim] || m.prim,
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
 * @returns {Array<{ name: string, compact: boolean, fields: Column[] }>}
 */
export function types(scope, extend = {}) {
  return Object.entries(schemas[scope]).map(([name, base]) => ({
    name,
    compact: false,
    fields: fields(merge(name, base, extend[name]))
  }))
}

/**
 * File fields resolve on read. Required fields are checked on write.
 *
 * @param {RefInfo} ref
 * @param {Record<string, FieldType>} fields
 */
export function declare(ref, fields) {
  ref.fields ??= []
  for (const [name, m] of Object.entries(fields)) {
    ref.fields.push(name)
    if (m.prim === 'file') (ref.files ??= []).push(name)
    if (m.required) (ref.required ??= Object.create(null))[name] = m.prim
  }
}

const ROUTES = {
  join: 'join',
  accept: 'accept',
  deny: 'deny',
  'rotate-key': 'epoch',
  'del-refusal': 'del-by-id',
  upgrade: 'upgrade',
  revoke: 'revoke',
  'ask-key': 'owed',
  'del-owed': 'del-by-id',
  'cancel-join': 'del-by-id',
  'add-pass': 'pass',
  'del-pass': 'del-by-id'
}

export function routes(ns, name, kind) {
  const requestType = `@${ns}/${name}`
  if (kind === 'action') return [{ name, requestType }]
  const out = []
  if (kind === 'collection') out.push({ name: `add-${name}`, requestType })
  out.push({ name: `set-${name}`, requestType })
  out.push({ name: `del-${name}`, requestType: `@${ns}/del-by-id` })
  return out
}

export function indexes(ns, name, keys = {}) {
  return Object.entries(keys).map(([index, key]) => ({
    name: `${name}-${index}`,
    collection: `@${ns}/${name}`,
    key
  }))
}

// Reserve the same tables and routes we emit, including tables with no public ref.
export function builtins(ns, scope, root, extend) {
  const main = scope === 'main'
  const refs = {}
  const computed = main ? live(ns, root) : {}
  const tables = []
  const keys = []
  const dispatches = []
  if (main) {
    dispatches.push({ name: 'add-writer', requestType: `@${ns}/writer` })
    dispatches.push({ name: 'del-writer', requestType: `@${ns}/writer` })
  }
  for (const [name, def] of Object.entries(DEFS[scope])) {
    const { type, kind = 'collection' } = def
    const schema = `@${ns}/${type}`
    tables.push({ name, schema, key: kind === 'single' ? [] : ['id'] })
    const ref = { kind, path: [name], internal: true }
    if (main) {
      ref.verb = type
      declare(ref, schemas.main[type])
      dispatches.push(...routes(ns, type, kind))
    }
    if (def.indexes) {
      ref.indexes = def.indexes
      keys.push(...indexes(ns, name, def.indexes))
    }
    ref.schema = schema
    if (extend[type]) declare(ref, extend[type])
    refs[name] = ref
  }
  if (main) {
    for (const [name, { type, key = ['id'] }] of Object.entries(PRIVATE)) {
      tables.push({ name, schema: `@${ns}/${type}`, key })
    }
    for (const [name, type] of Object.entries(ROUTES)) {
      dispatches.push({ name, requestType: `@${ns}/${type}` })
    }
  }
  const taken = {
    refs: new Set([...tables.map((c) => c.name), ...Object.keys(computed)]),
    types: new Set(Object.keys({ ...schemas[scope], ...(main && schemas.rpc) })),
    routes: new Set(dispatches.map((d) => d.name))
  }
  return {
    ns,
    scope,
    extend,
    refs,
    computed,
    tables,
    keys,
    dispatches,
    taken,
    builtins: types(scope, extend),
    types: [],
    indexes: []
  }
}

// hrpc commands: name, request type, response type, streaming response
const COMMANDS = [
  ['init', 'req-empty', 'res-identity'],
  ['restore', 'req-restore', 'res-identity'],
  ['errors', 'req-empty', 'res-error', true],
  ['watch', 'req-query', 'res-rows', true],
  ['verb', 'req-verb', 'res-data'],
  ['link', 'req-link', 'res-identity', true],
  ['peek', 'req-empty', 'res-peek']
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
