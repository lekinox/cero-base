import b4a from 'b4a'
import c from 'compact-encoding'
import crypto from 'hypercore-crypto'
import z32 from 'z32'

import {
  ACTION,
  ADMIN,
  BUILT,
  COUNTERS,
  RANK,
  REMOVE,
  SINGLE,
  STATUS,
  VERSION,
  WRITE
} from '../lib/constants.js'
import { can, checkFields, checkRequired, stamp } from '../lib/utils.js'
import { CeroError } from '../lib/errors.js'
import { keyId } from '../lib/keys.js'
import { decodeId } from '../blobs/codec.js'
import { plainId } from './encryption.js'
import { unwrap } from './envelope.js'
import { registerMembership, must, writerIdOf } from './membership.js'

const UNSETTLED = new Set([STATUS.ASKING, STATUS.JOINING])
export const BESPOKE = new Set(['member', 'device'])

const REQUESTS = {
  'add-writer': 'writer',
  'del-writer': 'writer',
  join: 'join',
  accept: 'accept',
  deny: 'deny',
  'rotate-key': 'epoch',
  revoke: 'revoke',
  'ask-key': 'owed',
  'add-pass': 'pass'
}

const { ASKING, JOINING, IN, LEAVING, LEFT, REMOVED, DENIED, EXPIRED, CANCELLED } = STATUS
const MOVES = {
  [ASKING]: [JOINING, DENIED, EXPIRED, CANCELLED],
  [JOINING]: [IN, DENIED, CANCELLED],
  [IN]: [LEAVING, REMOVED],
  [LEAVING]: [LEFT, REMOVED],
  [LEFT]: [],
  [REMOVED]: [],
  [DENIED]: [],
  [EXPIRED]: [],
  [CANCELLED]: []
}

const AUTH_OPS = new Set([
  'add-writer',
  'del-writer',
  'revoke',
  'add-member',
  'set-member',
  'del-member',
  'add-device',
  'set-device',
  'del-device',
  'join',
  'accept'
])

async function together(read, ...others) {
  await Promise.allSettled([read, ...others])
  return read
}

function moves(was, { status, invite }) {
  if (!MOVES[status]) return false
  if (!was || was.status === status || MOVES[was.status].includes(status)) return true
  if (MOVES[was.status].length || !invite) return false
  if (status === ASKING) return invite !== was.invite
  return was.status === DENIED && status === JOINING && invite === was.invite
}

function checkHandle(was, op) {
  // Optional uints decode as zero. Zero is never a handle status.
  if (!op.status) {
    if (was) {
      for (const field of ['reason', 'removedBy', 'invite', 'writer']) op[field] = was[field]
    }
    op.status = was?.status ?? IN
  }
  must(moves(was, op), 'status')
}

/**
 * @typedef {{ key: Uint8Array, length: number, value: Uint8Array, timestamp: number }} Entry
 * @typedef {object} Applied
 * @property {Entry[]} landed
 * @property {Array<{ name: string, value: unknown }>} ops
 * @property {boolean} changed
 * @property {{ key: Uint8Array, length: number } | null} vouched
 * @property {number | null} version
 *
 * @typedef {object} Dispatcher
 * @property {(route: string, value: unknown, stamp: number) => Uint8Array} encode
 * @property {(route: string, value: Record<string, unknown>, stamp: number) => Record<string, unknown>} cut
 * @property {(value: Uint8Array, ctx: object) => Promise<void>} dispatch
 * @property {(view: object, writer: Uint8Array, writerId?: string) => Promise<string | null>} role
 * @property {(view: object, chain: Uint8Array[], telling?: { removed?: Uint8Array, standing?: Uint8Array }) => Promise<boolean>} stands
 * @property {(view: object) => Promise<number>} version
 * @property {(view: object) => Promise<Array<number | null> | null>} built
 * @property {(nodes: Entry[], view: object, host: object) => Promise<Applied>} apply
 */

/**
 * @param {import('./index.js').Database} db
 * @returns {Dispatcher}
 */
export function makeDispatcher(db) {
  const { spec, ns, start, refs, _opInfo: routes, _hooks: hooks, _onerror: onerror } = db
  const router = new spec.dispatch.Router()
  const since = spec.meta?.since
  const encodingVersions = spec.meta?.encoding

  const col = (name) => `@${ns}/${name}`
  const countersCol = col(COUNTERS)
  const devicesCol = col('devices')
  const upgrade = `@${ns}/upgrade`

  // Encoding, replay, notifications and pushes use the same route descriptions.
  const fileIds = ['id', ...(refs.files?.files ?? [])]
  function columns(type) {
    const fields = type && since?.types[type]
    const entries = fields ? Object.entries(fields) : []
    const maxField = entries.reduce((max, [, version]) => Math.max(max, version), 0)
    return { fields, entries, maxField }
  }
  const empty = columns(null)
  for (const [name, ref] of Object.entries(refs)) {
    if (ref.live || ref.kind === 'handle') continue
    const action = ref.kind === ACTION
    const verb = action ? name : ref.verb || name
    const push = ref.push ? name : undefined
    const touch = action ? '*' : name
    const info = { name: verb, thing: name, touch, push }
    const fields = columns(ref.schema)
    if (action) {
      routes.set(col(name), { ...info, op: name, ...fields })
      continue
    }
    const row = { ...info, table: name, ...fields }
    if (ref.kind !== SINGLE) routes.set(col('add-' + verb), { ...row, op: 'add' })
    routes.set(col('set-' + verb), { ...row, op: 'set' })
    routes.set(col('del-' + verb), { ...info, op: 'del', ...empty })
  }

  const roleCache = new Map()
  let lastView = null
  let lastHead = null
  let lastBuilt = null
  let lastVersion = null
  const sameHead = (view, head) =>
    lastView === view &&
    head &&
    lastHead &&
    head.length === lastHead.length &&
    b4a.equals(head.key, lastHead.key)

  async function bump(view, name) {
    const value = ((await view.get(countersCol, { name }))?.value ?? 0) + 1
    await view.insert(countersCol, { name, value })
    return value
  }
  const versionOf = async (view) => (await view.get(countersCol, { name: VERSION }))?.value ?? start

  const built = async (view) => {
    const row = await Promise.all(
      BUILT.map(async (name) => (await view.get(countersCol, { name }))?.value ?? null)
    )
    return row[0] === null && !(await view.findOne(devicesCol, {})) ? null : row
  }

  function checkFiles(name, row) {
    const fields = name === 'files' ? fileIds : refs[name]?.files
    if (!fields) return
    for (const field of fields) {
      if (row[field] == null) continue
      try {
        decodeId(row[field])
      } catch (err) {
        throw CeroError.REFUSED('file', err.message)
      }
    }
  }

  function attribute(row, existing, who) {
    row.updatedBy = who.memberId
    row.createdBy = existing?.createdBy ?? who.memberId
  }

  async function insert(view, name, op, stored, who) {
    checkFiles(name, op)
    if (name !== COUNTERS) {
      const existing = await (stored ?? (op.id != null ? view.get(col(name), op) : null))
      if (existing?.createdAt != null) op.createdAt = existing.createdAt
      // A before hook can replace a row. Only the signed writer may supply its authors.
      if (refs[name]?.authored) attribute(op, existing, who)
      if (name === 'files') {
        op.memberId = existing?.memberId ?? who.memberId
        if (existing) {
          op.stamp = existing.stamp
          op.from = existing.from
        }
      }
      op.index = existing?.index ?? (await bump(view, name))
    }
    await view.insert(col(name), op)
  }

  const pick = (op, ctx) => (ctx.nested ? null : hooks.get(op))
  const refName = (ref) => (typeof ref === 'string' ? ref : ref?.name)
  const isSingle = (name) => refs[name]?.kind === SINGLE
  const verbOf = (name) => refs[name]?.verb || name
  const storedOf = (view, name, id) =>
    isSingle(name) ? view.get(col(name), {}) : view.get(col(name), { id })

  function encode(route, value, stamp) {
    if (route !== upgrade) {
      const routeInfo = routes.get(route)
      if ((since?.routes[route] ?? 0) > stamp) {
        throw CeroError.UNSUPPORTED(`'${routeInfo?.thing ?? route}'`)
      }
      if (routeInfo?.maxField > stamp) {
        for (const [field, version] of routeInfo.entries) {
          if (version > stamp && value?.[field]) {
            throw CeroError.UNSUPPORTED(`'${field}' in '${routeInfo.thing}'`)
          }
        }
      }
    }
    return spec.dispatch.encode(route, value, { version: encodingVersions?.[stamp] })
  }

  function cut(route, value, stamp) {
    const routeInfo = routes.get(route)
    if (!routeInfo || routeInfo.maxField <= stamp) return { ...value }
    const row = {}
    for (const field in value) {
      if ((routeInfo.fields?.[field] ?? 0) <= stamp) row[field] = value[field]
    }
    return row
  }

  function parse(value) {
    try {
      return spec.dispatch.decode(value)
    } catch (err) {
      if (err?.code !== 'HANDLER_NOT_FOUND_BY_ID') throw err
      throw CeroError.REFUSED('route', `${err.message}: a route this build does not know`)
    }
  }

  async function decode(value, stamp, view, op = parse(value)) {
    if (op.name === upgrade) return op
    const routeInfo = routes.get(op.name)
    const routeSince = since?.routes[op.name] ?? 0
    must(!(routeSince > stamp), 'route', `${op.name} is newer than its op`)
    if (!routeInfo || routeInfo.maxField <= stamp) return op
    const row = routeInfo.table ? await storedOf(view, routeInfo.table, op.value.id) : null
    for (const [field, version] of routeInfo.entries) {
      if (version > stamp) op.value[field] = row?.[field] ?? null
    }
    return op
  }

  function mintId(ctx) {
    let count = 0
    let seed = null
    return async (view, name) => {
      if (!seed) {
        const node = ctx.node
        seed = node
          ? crypto.hash([node.key, c.encode(c.uint, node.length), ctx.raw])
          : crypto.hash([ctx.key, ctx.raw])
      }
      for (;;) {
        const id = z32.encode(crypto.hash([seed, c.encode(c.uint, count++)]).subarray(0, 16))
        if (!(await view.get(name, { id }))) return id
      }
    }
  }

  function operators(ctx) {
    ctx.mint ??= mintId(ctx)
    const mint = ctx.mint
    const send = async (name, verb, next) => {
      ctx.touched?.push(name)
      const value = spec.dispatch.encode(`@${ns}/${verb}-${verbOf(name)}`, next)
      return router.dispatch(await decode(value, ctx.stamp, ctx.view), { ...ctx, nested: true })
    }
    const write = (name, verb, row, next) => {
      checkFields(name, refs[name], row)
      checkRequired(name, refs[name], next)
      return send(name, verb, next)
    }
    return {
      get: (ref, query) => db._read(ctx.view, refName(ref), query),
      put: async (ref, row) => {
        const name = refName(ref)
        const single = isSingle(name)
        const id = single ? undefined : (row.id ?? (await mint(ctx.view, col(name))))
        await write(
          name,
          single ? 'set' : 'add',
          row,
          stamp(single ? row : { ...row, id }, null, ctx.ts)
        )
        return { data: await storedOf(ctx.view, name, id) }
      },
      set: async (ref, row) => {
        const name = refName(ref)
        const single = isSingle(name)
        if (!single && !row.id) throw CeroError.INVALID(`set('${name}') needs an id`)
        const was = await storedOf(ctx.view, name, row.id)
        const verb = single || BESPOKE.has(verbOf(name)) ? 'set' : 'add'
        await write(name, verb, row, stamp({ ...was, ...row }, was?.createdAt, ctx.ts))
        return { data: await storedOf(ctx.view, name, row.id) }
      },
      del: (ref, id) => {
        const name = refName(ref)
        return send(name, 'del', { id: isSingle(name) ? '' : id })
      }
    }
  }

  async function fire(registered, hookCtx, vote) {
    let granted = false
    for (const fn of registered) {
      let verdict
      try {
        const result = fn(hookCtx)
        if (result === undefined) continue
        verdict = await result
      } catch (err) {
        throw CeroError.REFUSED('hook', err.message)
      }
      must(!vote || verdict !== false, 'hook')
      if (verdict === 'grant') granted = true
    }
    return granted
  }

  async function hooked(registered, meta, ctx, write, { rule = null, who = null } = {}) {
    if (!registered) {
      must(!rule || meta.ranked, rule)
      await write(meta.row)
      return meta.row
    }
    const writer = who ?? (await author(ctx))
    const hookCtx = {
      id: null,
      row: null,
      existing: null,
      ...meta,
      ...writer,
      device: writerIdOf(ctx),
      ts: ctx.ts ?? 0,
      ...operators(ctx)
    }
    const granted = await fire(registered.before, hookCtx, true)
    must(
      !rule || meta.ranked || (granted && Boolean(writer.memberId) && can(writer.role, WRITE)),
      rule
    )
    await write(hookCtx.row)
    if (registered.after.length) {
      ctx.later ??= []
      ctx.later.push(async () => {
        Object.assign(hookCtx, await author(ctx))
        await fire(registered.after, hookCtx, false)
      })
    }
    return hookCtx.row
  }

  async function save(ctx, op, name, row, { stored, who, rule, ranked } = {}) {
    const registered = pick(op, ctx)
    if (registered) stored ??= ctx.view.get(col(name), { id: row.id })
    const meta = { op, name, id: row.id, row, existing: registered ? await stored : null }
    if (rule) meta.ranked = ranked
    if (registered?.before.length) stored = undefined
    return hooked(registered, meta, ctx, (r) => insert(ctx.view, name, r, stored, who), {
      who,
      rule
    })
  }

  const requireWrite = async (ctx) => {
    const who = await author(ctx)
    must(can(who.role, WRITE), 'write')
    return who
  }
  function requireOwn(name, who, existing) {
    const owner = refs[name].authored ? 'createdBy' : 'memberId'
    must(!existing || existing[owner] === who.memberId || can(who.role, REMOVE), 'own')
  }

  const load = async (ctx, name, id, needed = true) => {
    const stored = needed ? storedOf(ctx.view, name, id) : null
    const who = await together(requireWrite(ctx), stored)
    return { who, stored, existing: await stored }
  }

  const setSingle = (name) => async (op, ctx) => {
    const registered = pick('set', ctx)
    const { who, existing } = await load(ctx, name, op.id, registered)
    op.memberId = who.memberId
    const meta = { op: 'set', name, row: op, existing }
    const write = (row) => {
      checkFiles(name, row)
      return ctx.view.insert(col(name), row)
    }
    return hooked(registered, meta, ctx, write, { who })
  }

  const writeRow = (name, verb, own) => async (op, ctx) => {
    const { who, stored, existing } = await load(ctx, name, op.id)
    if (name === 'handles') checkHandle(existing, op)
    if (verb === 'set' && !existing) return
    if (own) requireOwn(name, who, existing)
    const row = verb === 'set' ? { ...existing, ...op } : op
    if (refs[name].authored) attribute(row, existing, who)
    else row.memberId = who.memberId
    await save(ctx, verb, name, row, { stored, who })
  }

  const remove = (name, own) => async (op, ctx) => {
    const registered = pick('del', ctx)
    const { who, existing } = await load(ctx, name, op.id, own || registered || name === 'handles')
    if (name === 'handles') must(!UNSETTLED.has(existing?.status), 'status')
    if (own) requireOwn(name, who, existing)
    const single = isSingle(name)
    const meta = single ? { op: 'del', name, existing } : { op: 'del', name, id: op.id, existing }
    const write = () => ctx.view.delete(col(name), single ? {} : op)
    return hooked(registered, meta, ctx, write, { who })
  }

  function add(verb, fn) {
    const route = col(verb)
    if (!routes.has(route)) {
      const dash = verb.indexOf('-')
      const op = dash < 0 ? verb : verb.slice(0, dash)
      const name = verb.slice(dash + 1)
      const fields = columns(REQUESTS[verb] && col(REQUESTS[verb]))
      routes.set(route, { op, name, touch: '*', thing: route, ...fields })
    }
    router.add(route, async (op, ctx) => {
      if (AUTH_OPS.has(verb)) {
        ctx.auth = null
        ctx.onAuthDirty?.()
      }
      const outerLater = ctx.later
      ctx.later = null
      try {
        await fn(op, ctx)
        if (ctx.later) {
          for (let i = 0; i < ctx.later.length; i++) await ctx.later[i]()
        }
      } finally {
        ctx.later = outerLater
      }
    })
  }

  const { author, roleOf, stands } = registerMembership(db, {
    add,
    load,
    save,
    pick,
    hooked,
    bump,
    versionOf
  })

  add('upgrade', async (op, ctx) => {
    must(ctx.host.genesis || RANK[await roleOf(ctx)] >= RANK[ADMIN], 'upgrade')
    if (op.version > (await versionOf(ctx.view))) {
      await ctx.view.insert(countersCol, { name: VERSION, value: op.version })
    }
  })

  add('add-file', writeRow('files', 'put', true))
  add('set-file', writeRow('files', 'set', true))
  add('del-file', remove('files', true))

  add('add-handle', writeRow('handles', 'put', false))
  add('set-handle', writeRow('handles', 'set', false))
  add('del-handle', remove('handles', false))

  for (const [name, info] of Object.entries(refs)) {
    if (info.internal || info.kind === 'handle') continue
    if (info.kind === ACTION) {
      add(name, async (op, ctx) => {
        const registered = pick(name, ctx)
        if (!registered?.after.length) return onerror(CeroError.UNKNOWN('action hook', name))
        const who = await requireWrite(ctx)
        await hooked(registered, { op: name, name, row: op }, ctx, () => {}, { who })
      })
    } else if (info.kind === SINGLE) {
      add(`set-${name}`, setSingle(name))
      add(`del-${name}`, remove(name, false))
    } else {
      add(`set-${name}`, writeRow(name, 'set', info.own))
      add(`add-${name}`, writeRow(name, 'put', info.own))
      add(`del-${name}`, remove(name, info.own))
    }
  }

  return {
    encode,
    cut,
    dispatch: async (value, ctx) => {
      const op = await decode(value, ctx.stamp, ctx.view)
      const base = ctx.baseView
      if (base && sameHead(base, base.engine?.head?.() ?? null)) ctx.auth = roleCache
      ctx.raw = value
      return router.dispatch(op, ctx)
    },
    role: (view, writer, writerId) => roleOf({ view, key: writer, writerId }),
    stands,
    version: versionOf,
    built,
    async apply(nodes, view, host) {
      const dbKey = db.key
      const cached = sameHead(view, view.engine?.head?.() ?? null)
      if (!cached) roleCache.clear()
      let authDirty = false
      const before = cached ? lastBuilt : await built(view)
      const tx = view.transaction()
      const calls = []
      const deferred = Object.create(host)
      deferred.addWriter = (...args) => void calls.push(['addWriter', args])
      deferred.removeWriter = (...args) => void calls.push(['removeWriter', args])
      const epochs = []
      const touched = []
      const landed = []
      const decodedOps = []
      let refusal = null
      let version = cached ? lastVersion : null
      const { plain } = db.bee
      const onAuthDirty = () => {
        authDirty = true
        roleCache.clear()
      }

      for (const node of nodes) {
        const entry = unwrap(node.value)
        if (!entry) {
          onerror(CeroError.INVALID('an op with no envelope'))
          continue
        }
        let join
        if (plain.size && plain.has(plainId(node.key, node.length - 1))) {
          try {
            join = spec.dispatch.decode(entry.body)
          } catch {}
          if (join?.name !== col('join') && join?.name !== col('cancel-join')) {
            onerror(
              CeroError.REFUSED(
                'key',
                'a block written without the key carries a join or its cancel only'
              )
            )
            continue
          }
        }
        version ??= await versionOf(tx)
        const stamp = Math.min(entry.version, version)
        if (stamp > db.version) {
          db._replica.skip(stamp)
          continue
        }
        try {
          const op = await decode(entry.body, stamp, tx, join)
          if (op.name === upgrade) version = null
          await router.dispatch(op, {
            view: tx,
            host: deferred,
            key: node.key,
            writerId: node.key ? keyId(node.key) : null,
            raw: entry.body,
            dbKey,
            auth: authDirty ? null : roleCache,
            onAuthDirty,
            node,
            ts: node.timestamp,
            stamp,
            epochs,
            touched
          })
          landed.push(node)
          decodedOps.push(op)
        } catch (err) {
          if (!(err?.isCeroError === true && err.code === 'REFUSED')) {
            onerror(err)
            continue
          }
          refusal = err
          break
        }
      }
      if (refusal) {
        await tx.close()
        onerror(refusal)
        await view.flush()
        if (authDirty) roleCache.clear()
        return { landed: [], ops: [], changed: false, vouched: null, version: null }
      }
      const changed = tx.updated()
      const own = db._replica.build()
      const ours = !before || (before[0] === own[0] && before[1] === own[1] && before[2] === own[2])
      for (let i = 0; ours && i < BUILT.length; i++) {
        if (before?.[i] !== own[i]) {
          await tx.insert(countersCol, { name: BUILT[i], value: own[i] })
        }
      }
      version ??= await versionOf(tx)
      await tx.flush()
      if (changed) for (const name of touched) db._touched.add(name)
      for (const [fn, args] of calls) await host[fn](...args)
      for (const row of epochs) {
        try {
          await db.rotation.learn(row)
        } catch (err) {
          onerror(err)
        }
      }
      await view.flush()
      lastView = view
      lastHead = view.engine?.head?.() ?? null
      lastBuilt = ours ? own : before
      lastVersion = version
      let vouched = null
      const last = nodes.at(-1)
      if (!authDirty && last?.key && last === landed.at(-1)) {
        const info = roleCache.get(keyId(last.key))
        if (info && RANK[info.role] >= RANK[ADMIN]) {
          vouched = { key: last.key, length: last.length }
        }
      }
      return { landed, ops: decodedOps, changed, vouched, version }
    }
  }
}
