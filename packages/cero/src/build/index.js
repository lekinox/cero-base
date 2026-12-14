import { join, resolve } from 'path'
import { promises as fs, existsSync, readFileSync } from 'fs'
import { pathToFileURL } from 'url'

import b4a from 'b4a'
import crypto from 'hypercore-crypto'
import Hyperschema from 'hyperschema'
import HyperdbBuilder from 'hyperdb/builder'
import Hyperdispatch from 'hyperdispatch'
import HRPCBuilder from 'hrpc'

import { CeroError } from '@cero-base/core/errors'

import { NS } from '../lib/constants.js'
import { bundled, extensionsOf } from '../extensions/index.js'
import { reserved } from '../lib/reserved.js'
import { operatorNames } from '../lib/spec.js'
import * as internal from './internal.js'

/**
 * @typedef {import('@cero-base/core/schema').SchemaDefs} SchemaDefs
 * @typedef {SchemaDefs & { local?: SchemaDefs }} SchemaInput
 *
 * @typedef {object} BuildOpts
 * @property {string} [ns]  Namespace prefix for emitted schema ids. Defaults to `'cero'`.
 * @property {string | import('../extensions/index.js').Extension[]} [extensions] A module exporting `extensions`, resolved from `specDir`, or an array to also pass at runtime. Defaults to the bundled extensions. Use [] to disable them.
 * @property {string | import('../lib/spec.js').Operators} [operators] A module exporting `operators`, relative to `specDir`, or a map of functions to pass again at startup.
 */

/**
 * Compile a cero schema into wire-level artifacts and write them to disk.
 *
 * @param {string} specDir          Output directory.
 * @param {SchemaInput} schema      The app's declarations.
 * @param {BuildOpts} [opts]
 * @returns {Promise<void>}
 */
export async function build(specDir, schema, { ns = NS, extensions, operators = {} } = {}) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    throw CeroError.REQUIRED('schema')
  }
  const exts = await load(specDir, 'extensions', extensions, (list) => extensionsOf(null, list))
  const names = await load(specDir, 'operators', operators, operatorNames)

  const extend = {}
  const defs = {}
  fold(schema, defs, extend)
  for (const ext of exts) {
    const types = Object.keys(defs).filter((k) => k !== 'local' && isPlainHandle(defs[k]))
    const entries = typeof ext.schema === 'function' ? ext.schema(types) : ext.schema
    if (entries) fold(entries, defs, extend, bundled.includes(ext))
  }

  const { local: own, ...root } = defs
  const handles = {}
  for (const [name, child] of Object.entries(root)) {
    if (!isPlainHandle(child)) continue
    if (child.later) throw CeroError.INVALID(`'${name}' is a handle type: ${LATER_HINT}`)
    handles[name] = child
    root[name] = { kind: 'handle', type: name }
  }
  const main = compile(root, ns, 'main', extend, true)
  const local = compile(own || {}, ns, 'local')
  for (const [name, child] of Object.entries(handles)) {
    handles[name] = compile(child, ns, 'main', extend)
  }
  const compiled = [main, ...Object.values(handles)]

  // a refused build leaves the spec as it was: it is written beside it and moved in whole
  const next = `${specDir}.next`
  await fs.rm(next, { recursive: true, force: true })
  if (existsSync(specDir)) await fs.cp(specDir, next, { recursive: true })
  try {
    const rpc = { types: internal.types('rpc'), commands: internal.commands(ns) }
    emit(join(next, 'main'), main, rpc)
    emit(join(next, 'local'), local)
    for (const [name, handle] of Object.entries(handles)) {
      emit(join(next, 'handles', name), handle)
    }

    const dirs = ['main', ...Object.keys(handles).map((n) => join('handles', n))]
    const { version, start, target, dated, shape } = await contract(next, dirs, compiled)
    // what a write means to Cero: a view applied under older rules applies its log again
    const rules = internal.contract.version
    const app = { version, rules, start, target }
    const meta = { ...main.meta, ...app, ...dated[0], local: local.meta, handles: {} }
    for (const [i, type] of Object.keys(handles).entries()) {
      meta.handles[type] = { ...handles[type].meta, type, ...app, ...dated[i + 1] }
    }

    if (names.length) meta.operators = names
    meta.signature = digest([shape, local.types, [rpc.types, rpc.commands], meta])
    await fs.writeFile(join(next, 'client.js'), clientModule(meta))
    await fs.writeFile(join(next, 'worker.js'), workerModule)
    const entry = wireModule(meta, Object.keys(handles), extensions, operators)
    await fs.writeFile(join(next, 'index.js'), entry)
  } catch (err) {
    await fs.rm(next, { recursive: true, force: true })
    throw err
  }
  await fs.rm(specDir, { recursive: true, force: true })
  await fs.rename(next, specDir)
}

async function load(dir, key, value, validate) {
  if (typeof value !== 'string') return validate(value)
  if (!value.trim()) throw CeroError.INVALID(key + ' module')
  const url = value.startsWith('.') ? pathToFileURL(resolve(dir, value)).href : value
  const mod = await import(url)
  if (mod[key] == null) throw CeroError.INVALID(`'${value}' must export ${key}`)
  return validate(mod[key])
}

const FILE_FIELDS = ['data', 'type', 'size', 'url']

function fold(entries, target, extend, defaults = false) {
  for (const [name, ref] of Object.entries(entries)) {
    const held = target[name]
    if (ref?.kind === 'extend') {
      if (ref.later) throw CeroError.INVALID(`'${name}' extends a builtin: ${LATER_HINT}`)
      const type = internal.DEFS.main[name]?.type
      if (!type) throw CeroError.INVALID(`'${name}' is not an extendable builtin`)
      for (const field of Object.keys(ref.fields)) {
        const file = type === 'file' && FILE_FIELDS.includes(field)
        if (file || field === 'memberId' || (type === 'member' && field === 'status')) {
          throw CeroError.INVALID(written(field, name))
        }
      }
      // Keep the field order the builder assigned to extensions in existing stores.
      extend[type] = { ...ref.fields, ...combine(name, extend[type], ref.fields, defaults) }
    } else if (!held) {
      target[name] = ref
    } else if (isPlainHandle(ref)) {
      if (!isPlainHandle(held)) throw CeroError.INVALID('conflicting ref ' + name)
      fold(ref, (target[name] = { ...held }), extend, defaults)
    } else if (!defaults) {
      if (held.kind !== ref.kind) throw CeroError.INVALID('conflicting ref ' + name)
      target[name] = { ...held, fields: combine(name, held.fields, ref.fields) }
    }
  }
}

function combine(name, held = {}, fields, defaults) {
  const out = { ...held }
  for (const [key, field] of Object.entries(fields)) {
    const was = held[key]
    if (!was) out[key] = field
    else if (!defaults && ['prim', 'array', 'required', 'later'].some((k) => was[k] !== field[k])) {
      throw CeroError.INVALID(`conflicting field ${name}.${key}`)
    }
  }
  return out
}

function isPlainHandle(v) {
  return v && typeof v === 'object' && typeof v.kind !== 'string' && !v.prim
}

function compile(root, ns, scope, extend = {}, top = false) {
  const { refs, computed, keys, ...ctx } = internal.builtins(ns, scope, top, extend)
  ctx.meta = { ns, refs }
  ctx.definitions = root

  for (const [name, node] of Object.entries(root)) {
    if (!node.kind || node.kind === 'extend') continue
    if (ctx.taken.refs.has(name)) throw CeroError.INVALID(`'${name}' is a builtin ref, rename it`)
    if (reserved(name)) {
      throw CeroError.INVALID(`'${name}' is taken by the handle or the client, rename it`)
    }
    if (node.kind === 'handle') {
      if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(name)) {
        throw CeroError.INVALID(
          `'${name}' is not a handle name: a letter, then letters, digits or _; rename it`
        )
      }
      refs[name] = { kind: 'handle', type: node.type || name, schema: `@${ns}/handle` }
      continue
    }
    register(name, node, ctx)
  }

  Object.assign(refs, computed)
  ctx.indexes.push(...keys)
  return ctx
}

const LATER_HINT = 't.later holds back a field, a collection, a single or an action'

const written = (field, name) => `'${field}' in '${name}' is a field Cero writes, rename it`

function register(name, node, ctx) {
  const fqn = `@${ctx.ns}/${name}`
  const { kind, indexes } = node
  if (ctx.scope === 'main') {
    for (const route of internal.routes(ctx.ns, name, kind)) {
      if (ctx.taken.routes.has(route.name)) {
        throw CeroError.INVALID(`'${name}' makes Cero's route '${route.name}', rename it`)
      }
      ctx.taken.routes.add(route.name)
      ctx.dispatches.push(route)
    }
  }
  if (ctx.taken.types.has(name)) throw CeroError.INVALID(`'${name}' is a builtin type, rename it`)
  if (ctx.scope === 'local') {
    const marked = Object.keys(node.fields).find((field) => node.fields[field].later)
    const held = node.later ? `'${name}'` : marked && `'${marked}' in '${name}'`
    if (held) throw CeroError.INVALID(`${held} is local: t.later holds back what a database shares`)
  }
  const collection = kind === 'collection'
  const authored = collection && ctx.scope === 'main'
  if (!collection && kind !== 'single' && kind !== 'action') return
  const fields = internal.fields(node.fields)
  if (collection) {
    const field = [...internal.BASE, ...internal.ACTORS].find((f) => f.name in node.fields)
    if (field) throw CeroError.INVALID(written(field.name, name))
    if (authored) fields.unshift(...internal.ACTORS)
    fields.unshift(...internal.BASE)
  } else if (kind === 'single' && 'memberId' in node.fields) {
    throw CeroError.INVALID(written('memberId', name))
  }
  ctx.types.push({ name, compact: false, fields })
  const ref = { kind, path: [name], schema: fqn }
  ctx.meta.refs[name] = ref
  if (kind !== 'action') internal.declare(ref, node.fields)
  if (collection) {
    ref.fields = fields.map((field) => field.name)
    ref.authored = authored
    if (node.own) ref.own = true
  }
  if (node.push) ref.push = true
  if (kind === 'action') return
  ctx.tables.push({ name, schema: fqn, key: collection ? ['id'] : [] })
  if (!collection) return
  if (indexes) ref.indexes = indexes
  ctx.indexes.push(...internal.indexes(ctx.ns, name, indexes))
  // The implicit index lets main collections push reverse and limit down to the database.
  if (ctx.scope === 'main' && !indexes?.index) {
    ctx.indexes.push({ name: `${name}-index`, collection: fqn, key: ['index'] })
    ref.orderIndex = true
  }
}

// Only stored data and write rules change the app's contract. RPC has its own signature.
async function contract(specDir, dirs, compiled) {
  const file = join(specDir, 'contract.json')
  const kept = existsSync(file) ? JSON.parse(await fs.readFile(file, 'utf-8')) : null
  // apply reads own from the reader's spec, so a collection keeps the one it shipped with
  const own = { ...kept?.own }
  dirs.forEach((dir, i) => {
    const was = own[dir] || {}
    const now = owned(compiled[i].meta.refs)
    for (const [name, on] of Object.entries(now)) {
      if (name in was && was[name] !== on) {
        throw CeroError.INVALID(
          `'${name}' in ${dir} shipped ${on ? 'without' : 'with'} own: a new rule needs a new collection`
        )
      }
    }
    own[dir] = { ...was, ...now }
  })
  const shapes = await Promise.all(dirs.map((dir) => shapeOf(join(specDir, dir))))
  const shape = digest([internal.contract.version, ...shapes.map((s) => s.stored)])
  const version = kept ? kept.version + Number(kept.shape !== shape) : 1
  const rules = internal.contract.version
  const start = 1
  const floor = kept?.rules === rules ? kept.floor : version
  const history = kept?.history ?? {}
  history[version] = Object.fromEntries(dirs.map((dir, i) => [dir, shapes[i].builders]))

  const contracts = Object.keys(history).map(Number)
  const since = (c) => (c === start ? 0 : c)
  const dated = dirs.map((dir, i) => {
    const first = (at, v) => since(contracts.find((c) => history[c][dir]?.[at] >= v))
    const [types, , routes] = shapes[i].stored
    const out = {
      since: {
        routes: Object.fromEntries(routes.schema.map((r) => [r.name, first(1, r.version)])),
        types: Object.fromEntries(
          types.schema.map((type) => [
            `@${type.namespace}/${type.name}`,
            Object.fromEntries(type.fields.map((f) => [f.name, first(0, f.version)]))
          ])
        )
      },
      encoding: Object.fromEntries(
        contracts.filter((c) => history[c][dir]).map((c) => [c, history[c][dir][0]])
      )
    }
    const { ns, refs } = compiled[i].meta
    for (const ref of Object.values(refs)) {
      if (ref.live) ref.since = 0
      else if (ref.kind === 'handle') {
        ref.since = since(contracts.find((c) => history[c][join('handles', ref.type)]))
      } else ref.since = out.since.routes[routeOf(ref, ns)]
    }
    return out
  })

  const target = aim(
    dirs.flatMap((dir, i) => declared(compiled[i], dated[i].since.types)),
    Math.max(kept?.target ?? start, floor),
    version
  )
  await fs.writeFile(
    file,
    JSON.stringify({ version, shape, own, rules, start, floor, target, history }, null, 2) + '\n'
  )
  return { version, start, target, dated, shape }
}

function digest(value) {
  return b4a.toHex(crypto.hash(b4a.from(JSON.stringify(value))))
}

function routeOf({ kind, path, verb }, ns) {
  if (kind === 'action') return `@${ns}/${path[0]}`
  if (kind === 'single') return `@${ns}/set-${path[0]}`
  return `@${ns}/add-${verb || path[0]}`
}

// every thing the app declares in a directory, with its since and whether t.later holds it back
function declared({ definitions, meta, extend }, types) {
  const out = []
  for (const [name, ref] of Object.entries(meta.refs)) {
    const node = definitions[name]
    const held = node?.later === true
    if (node) out.push({ label: `'${name}'`, since: ref.since, mark: held, held })
    const fields = ref.internal ? extend[ref.verb] : node?.fields
    for (const [field, def] of Object.entries(fields ?? {})) {
      const mark = def.later === true
      const since = types[ref.schema][field]
      out.push({ label: `'${field}' in '${name}'`, since, mark, held: held || mark })
    }
  }
  return out
}

// one below the oldest thing held back: things turn on in the order they shipped, and stay on
function aim(things, used, version) {
  const marks = things.filter((x) => x.mark)
  const gone = marks.find((x) => x.since <= used)
  if (gone) {
    throw CeroError.INVALID(
      `${gone.label} is in use already: a database may have it, so t.later cannot hold it back`
    )
  }
  if (marks.length === 0) return version
  const oldest = marks.reduce((a, b) => (b.since < a.since ? b : a))
  const target = oldest.since - 1
  const early = things.find((x) => !x.held && x.since > target)
  if (early) {
    throw CeroError.INVALID(
      `${early.label} shipped with or after ${oldest.label}, which t.later holds back: things turn on in the order they shipped, so mark it too, or release ${oldest.label}`
    )
  }
  return target
}

function owned(refs) {
  return Object.fromEntries(
    Object.entries(refs)
      .filter(([, ref]) => ref.kind === 'collection' && !ref.internal)
      .map(([name, ref]) => [name, ref.own === true])
  )
}

// what a spec directory stores: its collections, its routes and the types they name, nothing else in schema.json
async function shapeOf(dir) {
  const read = async (rel) => JSON.parse(await fs.readFile(join(dir, rel), 'utf-8'))
  const { version: types, ...schema } = await read('schema/schema.json')
  const { version: db, ...collections } = await read('db/db.json')
  const { version: dispatch, ...routes } = await read('dispatch/dispatch.json')
  const named = new Set([
    ...collections.schema.map((x) => x.schema),
    ...routes.schema.map((x) => x.requestType)
  ])
  schema.schema = schema.schema.filter((type) => named.has(`@${type.namespace}/${type.name}`))
  return {
    stored: [schema, collections, routes],
    builders: [types || 1, dispatch || 1]
  }
}

function emit(dir, { ns, scope, builtins, types, tables, dispatches, indexes }, rpc) {
  const schemaDir = join(dir, 'schema')
  const dbDir = join(dir, 'db')
  const stored = new Set(tables.map((table) => table.schema))
  for (const route of dispatches) stored.add(route.requestType)

  const s = Hyperschema.from(schemaDir)
  const sns = s.namespace(ns)
  const keep = slots(schemaDir, ns, stored)
  for (const desc of [...builtins, ...types, ...(rpc?.types ?? [])]) sns.register(keep(desc))
  Hyperschema.toDisk(s, schemaDir, { esm: true })

  const db = HyperdbBuilder.from(schemaDir, dbDir)
  const dns = db.namespace(ns)
  for (const desc of tables) dns.collections.register(desc)
  for (const desc of indexes) dns.indexes.register(desc)
  HyperdbBuilder.toDisk(db, dbDir, { esm: true })
  if (scope === 'local') return

  const dispatchDir = join(dir, 'dispatch')
  const d = Hyperdispatch.from(schemaDir, dispatchDir)
  const xns = d.namespace(ns)
  const numbered = routeIds(dispatchDir, ns, dispatches)
  for (const desc of dispatches) xns.register(numbered(desc))
  Hyperdispatch.toDisk(d, dispatchDir, { esm: true })

  if (rpc) {
    const rpcDir = join(dir, 'rpc')
    const r = HRPCBuilder.from(schemaDir, rpcDir)
    const rns = r.namespace(ns)
    for (const desc of rpc.commands) rns.register(desc)
    HRPCBuilder.toDisk(r, rpcDir, { esm: true })
  }
}

function previous(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')).schema : []
}

// a route keeps the id the built spec gave it, and one the spec lacks takes the next free: its id
// is what an op starts with on the wire, and left to hyperdispatch a new route takes its position
// in the list, which a route registered after it already has
function routeIds(dispatchDir, ns, routes) {
  const built = previous(join(dispatchDir, 'dispatch.json'))
  // a built route stays in the spec: with no handler left for it, the first write would fail
  const names = new Set(routes.map((route) => `@${ns}/${route.name}`))
  const gone = built.find((route) => !names.has(route.name))
  if (gone) {
    throw CeroError.INVALID(
      `route '${gone.name}' shipped and this schema lacks it: every log holds writes to it, so what shipped stays declared as it was`
    )
  }
  const had = new Map(built.map((route) => [route.name, route.id]))
  let next = built.reduce((max, route) => Math.max(max, route.id + 1), 0)
  return (desc) => ({ ...desc, id: had.get(`@${ns}/${desc.name}`) ?? next++ })
}

// a field keeps the slot the built spec gave it, whichever schema declares it: hyperschema stores
// a row by position, and a type's fields are cero's, then its extensions', then the app's, so one
// more of cero's would take an extension's slot. A field the spec lacks goes after the ones it has
function slots(schemaDir, ns, stored) {
  const built = previous(join(schemaDir, 'schema.json'))
  const had = new Map(
    built
      .filter((x) => x.namespace === ns && x.fields)
      .map((x) => [x.name, x.fields.map((f) => f.name)])
  )
  return (desc) => {
    const names = had.get(desc.name)
    if (!names || !desc.fields) return desc
    const fields = new Map(desc.fields.map((f) => [f.name, f]))
    const kept = stored.has(`@${ns}/${desc.name}`)
    const ordered = []
    for (const name of names) {
      if (fields.has(name)) ordered.push(fields.get(name))
      else if (kept) {
        throw CeroError.INVALID(
          `'${name}' was removed from '${desc.name}': fields are stored by position`
        )
      }
      fields.delete(name)
    }
    // A required field has no absence marker, so an older row could not be decoded.
    const added = [...fields.values()]
    const late = kept && added.find((f) => f.required)
    if (late) {
      throw CeroError.INVALID(
        `'${late.name}' on '${desc.name}' is required, and rows stored before it lack it: add it without required`
      )
    }
    return { ...desc, fields: ordered.concat(added) }
  }
}

function imports(name) {
  const dir = `./handles/${name}`
  return `import ${name}Database from '${dir}/db/index.js'
import * as ${name}Dispatch from '${dir}/dispatch/index.js'
import * as ${name}Schema from '${dir}/schema/index.js'`
}

function handle(name) {
  return `    ${name}: { database: ${name}Database, dispatch: ${name}Dispatch, schema: ${name}Schema, meta: meta.handles.${name} }`
}

function named(list) {
  if (typeof list === 'string') return `import { extensions } from ${JSON.stringify(list)}`
  if (!list) return "import { bundled as extensions } from '@cero-base/cero/extensions'"
  return `const extensions = ${list.length === 0 ? '[]' : 'null'}`
}

function bindings(meta) {
  if (!meta.operators) return 'export const operators = {}'
  return `import { operatorsOf } from '@cero-base/cero/extensions'
export const operators = operatorsOf(spec)`
}

const workerModule = `// autogenerated by cero/build
import * as worker from '@cero-base/cero/server'
import { spec } from './index.js'
export { LOGS, STATUS, SETUP } from '@cero-base/cero'

export function serve(ipc, opts) {
  return worker.serve(ipc, spec, opts)
}
`

function clientModule(meta) {
  const refs = ({ refs }) =>
    Object.fromEntries(
      Object.entries(refs).map(([name, { kind, internal }]) => [name, { kind, internal }])
    )
  const handles = Object.fromEntries(
    Object.entries(meta.handles).map(([name, handle]) => [name, { refs: refs(handle) }])
  )
  const lite = {
    signature: meta.signature,
    operators: meta.operators,
    refs: refs(meta),
    local: { refs: refs(meta.local) },
    handles
  }
  return `// autogenerated by cero/build
import * as client from '@cero-base/cero/client'
import rpc from './main/rpc/index.js'
import * as schema from './main/rpc/messages.js'
export { LOGS, STATUS, SETUP } from '@cero-base/cero/client'

const spec = { rpc, schema, meta: ${JSON.stringify(lite)} }
const launch = (ipc, opts) => client.cero(ipc, spec, opts)
export const cero = Object.assign(launch, client.cero, { peek: (ipc) => client.cero.peek(ipc, spec) })
${bindings(meta)}
`
}

function wireModule(meta, names, extensions, operators) {
  const from = typeof operators === 'string'
  return `// autogenerated by cero/build
import database from './main/db/index.js'
import * as dispatch from './main/dispatch/index.js'
import * as schema from './main/schema/index.js'
import rpc from './main/rpc/index.js'
import localDatabase from './local/db/index.js'
import * as localSchema from './local/schema/index.js'
${names.map(imports).join('\n')}
${named(extensions)}
${from ? `import { operators as handlers } from ${JSON.stringify(operators)}` : ''}

export const meta = ${JSON.stringify(meta, null, 2)}

export const spec = {
  database,
  dispatch,
  schema,
  rpc,
  local: { database: localDatabase, schema: localSchema, meta: meta.local },
  meta,
  extensions,${from ? '\n  operators: handlers,' : ''}
  handles: {
${names.map(handle).join(',\n')}
  }
}
${bindings(meta)}
`
}
