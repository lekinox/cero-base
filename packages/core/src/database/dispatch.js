import b4a from 'b4a'
import c from 'compact-encoding'
import crypto from 'hypercore-crypto'
import z32 from 'z32'
import hid from 'hypercore-id-encoding'

import {
  ACTION,
  ADMIN,
  ASKS,
  ASSIGN,
  BUILT,
  COLLECTION,
  COUNTERS,
  EPOCHS,
  INVITE,
  MAX_PASS,
  OWED,
  OWNER,
  PASSES,
  RANK,
  REFUSALS,
  REMOVALS,
  REMOVE,
  SINGLE,
  SPENT,
  VERSION,
  WRITE
} from '../lib/constants.js'
import {
  can,
  isRank,
  grants,
  outranks,
  admission,
  joining,
  checkFields,
  checkRequired,
  stamp
} from '../lib/utils.js'
import { CeroError } from '../lib/errors.js'
import { keyId } from '../lib/keys.js'
import { getEncoding } from '../lib/spec/index.js'
import { decodeId } from '../blobs/codec.js'
import { Identity } from '../identity/index.js'
import { Invite } from '../pairing/invite.js'
import { keyPair } from '../mailbox/inbox.js'
import { wraps } from './encryption.js'

const Join = getEncoding('@cero/join')
const isKey = (b) => b?.byteLength === 32
const MAX_REMOVED = 64
const UNSETTLED = new Set(['asking', 'joining'])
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

const STATES = {
  asking: ['joining', 'denied', 'expired', 'cancelled'],
  joining: ['in', 'denied', 'cancelled'],
  in: ['leaving', 'removed'],
  leaving: ['left', 'removed'],
  left: [],
  removed: [],
  denied: [],
  expired: [],
  cancelled: []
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

export const chainOf = ({ key, proof }) => [...Identity.chain(proof).slice(1), key]
export const linkOf = (proof) => (Identity.verify(proof, null) ? proof : null)
export const leftId = (memberId) => `left:${memberId}`
export const toldId = (memberId) => `told:${memberId}`
export const seatChain = (device) => [
  hid.decode(device.memberId),
  ...keysOf(device.chain),
  device.key
]

/**
 * 32-byte keys back to back, or none when they are not that.
 *
 * @param {Uint8Array | null} [bytes]
 * @returns {Uint8Array[]}
 */
export function keysOf(bytes) {
  if (!bytes?.byteLength || bytes.byteLength % 32) return []
  const keys = new Array(bytes.byteLength >> 5)
  for (let i = 0; i < keys.length; i++) {
    keys[i] = bytes.subarray(i << 5, (i + 1) << 5)
  }
  return keys
}

const has = (keys, key) => keys.some((k) => b4a.equals(k, key))

/**
 * Refuses the op unless `ok`: a refusal discards the writer's batch on every peer.
 *
 * @param {unknown} allowed
 * @param {string} rule  The rule a refusal names.
 * @param {string} [message]
 */
function must(allowed, rule, message) {
  if (!allowed) throw CeroError.REFUSED(rule, message)
}

async function together(read, ...others) {
  await Promise.allSettled([read, ...others])
  return read
}

function moves(was, row) {
  const to = row.state || 'in'
  if (!STATES[to]) return false
  if (!was) return true
  const from = was.state || 'in'
  if (from === to || STATES[from].includes(to)) return true
  if (STATES[from].length || !row.invite) return false
  if (to === 'asking') return row.invite !== was.invite
  return from === 'denied' && to === 'joining' && row.invite === was.invite
}

function isIdentity(id) {
  try {
    return isKey(hid.decode(id))
  } catch {
    return false
  }
}

/**
 * Build the hyperdispatch router for a spec: wires membership, builtin, and
 * spec-defined collection/action ops, returning the router plus an apply loop.
 *
 * @param {object} opts
 * @param {{ dispatch: { Router: Function, encode: (name: string, value: unknown, opts?: { version?: number }) => Uint8Array }, meta?: { refs?: Record<string, { kind?: string, internal?: boolean, own?: boolean, verb?: string, fields?: string[], required?: Record<string, string> }>, encoding?: Record<string, number> } }} opts.spec  Generated hyperdispatch spec.
 * @param {string} opts.ns  Namespace prefix for collection and op names.
 * @param {number} opts.start  The version of a database that holds no version row.
 * @param {() => number} opts.contract  This build's contract: an op whose effective stamp is past it is skipped.
 * @param {(stamp: number) => void} opts.onskip  Called with the effective stamp of each op skipped as past the contract.
 * @param {() => number[]} opts.build  The row describing this build, kept in the view it applies: its database, rules, contract and the lowest version it skipped.
 * @param {(err: Error) => void} opts.onerror  Called when a malformed node is skipped.
 * @param {() => Uint8Array | null} opts.key  The database key, null until the bee booted.
 * @param {(row: { epoch: number, stamp: number, wrapped: Uint8Array, commit: Uint8Array }) => Promise<void>} opts.onepoch  Per-peer side of an applied rotation (skipped in dry runs).
 * @param {() => { publicKey: Uint8Array, secretKey: Uint8Array } | null} opts.room  The keypair behind the database's address, which joins that name no invite are sealed to.
 * @param {boolean} [opts.root]  The identity's own database, where a device key past a removed one stands while seated.
 * @param {(phase: 'before' | 'after', op: string) => Function[]} opts.hooks  Registered hooks for an op, run inside its transaction.
 * @param {(name: string) => void} opts.touch  Marks a ref written by a hook, once its batch commits, so its watchers tick.
 * @param {(view: object, name: string, query?: string | import('./index.js').Query) => Promise<import('./index.js').SingleResult | import('./index.js').ListResult>} opts.read  Planned read against a given view, for a hook's `ctx.get`.
 * @returns {{ encode: (route: string, value: unknown, stamp: number) => Uint8Array, cut: (route: string, value: Record<string, unknown>, stamp: number) => Record<string, unknown>, dispatch: (value: Buffer, ctx: object) => Promise<void>, role: (view: object, writer: Uint8Array) => Promise<string | null>, stands: (view: object, chain: Uint8Array[], telling?: { removed?: Uint8Array, standing?: Uint8Array }) => Promise<boolean>, version: (view: object) => Promise<number>, built: (view: object) => Promise<Array<number | null> | null>, apply: (nodes: Array<{ value: Buffer, key: Buffer, version: number }>, view: object, host: object) => Promise<{ landed: Array<{ value: Buffer, key: Buffer, version: number }>, changed: boolean }> }}  `apply` takes each op with its author's stamp, runs it at its effective stamp, and resolves to the nodes that landed and whether they changed a row.
 */
export function makeDispatcher({
  spec,
  ns,
  start,
  contract,
  onskip,
  build,
  onerror,
  key,
  onepoch,
  room,
  root = false,
  hooks,
  touch,
  read
}) {
  const router = new spec.dispatch.Router()
  const refs = spec.meta?.refs || {}
  const since = spec.meta?.since
  const encodingVersions = spec.meta?.encoding

  const collections = new Map()
  const col = (name) => {
    let path = collections.get(name)
    if (path === undefined) {
      path = `@${ns}/${name}`
      collections.set(name, path)
    }
    return path
  }
  const countersCol = col(COUNTERS)
  const removals = col(REMOVALS)
  const refusals = col(REFUSALS)
  const spent = col(SPENT)
  const asks = col(ASKS)
  const passes = col(PASSES)
  const membersCol = col('members')
  const devicesCol = col('devices')
  const invites = col('invites')
  const requests = col('requests')
  const epochsCol = col(EPOCHS)
  const upgrade = `@${ns}/upgrade`

  const allRows = (view, path) => view.find(path, {}).toArray()
  const rowOf = (view, path, id) => view.get(path, { id })
  const deleteRow = (view, path, id) => view.delete(path, { id })
  const getMember = (view, id) => rowOf(view, membersCol, id)
  const getDevice = (view, id) => rowOf(view, devicesCol, id)
  const memberDevices = async (view, memberId) =>
    (await allRows(view, devicesCol)).filter((d) => d.memberId === memberId)
  const seatWriter = (ctx, writer) => ctx.host.addWriter(writer, { isIndexer: true })

  const fileFields = new Map([['files', ['id']]])
  const routeMeta = new Map()
  const addMeta = (route, type, name, label = name) => {
    const fields = type ? since?.types[type] : null
    const entries = fields ? Object.entries(fields) : []
    let maxField = 0
    for (const [, version] of entries) {
      if (version > maxField) maxField = version
    }
    routeMeta.set(route, {
      name,
      thing: label ?? route,
      fields,
      routeSince: since?.routes[route] ?? 0,
      maxField,
      entries
    })
  }
  for (const [name, info] of Object.entries(refs)) {
    col(name)
    if (info.files?.length) fileFields.set(name, info.files)
    if (info.kind === ACTION) {
      addMeta(`@${ns}/${name}`, !info.live ? info.schema : null, null, name)
      continue
    }
    const verb = info.verb || name
    const schema = !info.live && info.kind !== 'handle' ? info.schema : null
    for (const op of ['add', 'set', 'del']) {
      addMeta(
        `@${ns}/${op}-${verb}`,
        op === 'del' ? null : schema,
        op === 'del' ? null : name,
        name
      )
    }
  }
  for (const [route, type] of Object.entries(REQUESTS)) {
    addMeta(`@${ns}/${route}`, `@${ns}/${type}`, null)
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

  const writerIdOf = (ctx) => ctx.writerId ?? (ctx.key ? keyId(ctx.key) : null)

  async function author(ctx) {
    const writerId = writerIdOf(ctx)
    if (ctx.auth && writerId) {
      const cached = ctx.auth.get(writerId)
      if (cached !== undefined) return cached
    }
    const memberId = writerId ? ((await getDevice(ctx.view, writerId))?.memberId ?? null) : null
    const role = memberId ? ((await getMember(ctx.view, memberId))?.role ?? null) : null
    const who = role ? { memberId, role } : { memberId: null, role: null }
    if (ctx.auth && writerId && role) ctx.auth.set(writerId, who)
    return who
  }

  const roleOf = async (ctx) => (await author(ctx)).role
  const boundElsewhere = async (view, writer, memberId) => {
    const device = await getDevice(view, keyId(writer))
    return !!device && device.memberId !== memberId
  }
  const orphans = async (view, id) => {
    const others = (await allRows(view, membersCol)).filter((m) => m.id !== id)
    return others.length > 0 && !others.some((m) => m.role === OWNER)
  }

  async function bump(view, name) {
    const value = ((await view.get(countersCol, { name }))?.value ?? 0) + 1
    await view.insert(countersCol, { name, value })
    return value
  }
  const owe = (view, value = 1) => view.insert(countersCol, { name: OWED, value })
  const versionOf = async (view) => (await view.get(countersCol, { name: VERSION }))?.value ?? start
  const hasSince = async (view, type, field) =>
    since?.types[`@${ns}/${type}`]?.[field] <= (await versionOf(view))

  const built = async (view) => {
    const row = await Promise.all(
      BUILT.map(async (name) => (await view.get(countersCol, { name }))?.value ?? null)
    )
    return row[0] === null && !(await view.findOne(devicesCol, {})) ? null : row
  }

  const recordRemoval = async (ctx, id, by, extra) => {
    const index = (await ctx.view.get(countersCol, { name: 'invites' }))?.value ?? 0
    await ctx.view.insert(removals, { id, index, by, ...extra })
  }

  function checkFiles(name, row) {
    const fields = fileFields.get(name)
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

  async function insert(view, name, op, stored) {
    checkFiles(name, op)
    if (name !== COUNTERS) {
      const existing = await (stored ?? (op.id != null ? view.get(col(name), op) : null))
      if (existing?.createdAt) op.createdAt = existing.createdAt
      op.index = existing?.index ?? (await bump(view, name))
    }
    await view.insert(col(name), op)
  }

  const pick = (op, ctx) => {
    if (ctx.nested) return null
    const before = hooks('before', op)
    const after = hooks('after', op)
    return before.length || after.length ? { before, after } : null
  }

  const refName = (ref) => (typeof ref === 'string' ? ref : ref?.name)
  const isSingle = (name) => refs[name]?.kind === SINGLE
  const verbOf = (name) => refs[name]?.verb || name
  const storedOf = (view, name, id) =>
    isSingle(name) ? view.findOne(col(name), {}) : rowOf(view, col(name), id)

  function encode(route, value, stamp) {
    if (route !== upgrade) {
      const routeInfo = routeMeta.get(route)
      const routeSince = routeInfo ? routeInfo.routeSince : (since?.routes[route] ?? 0)
      if (routeSince > stamp) {
        throw CeroError.UNSUPPORTED(`'${routeInfo?.thing ?? route}'`)
      }
      if (routeInfo && routeInfo.maxField > stamp) {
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
    const routeInfo = routeMeta.get(route)
    if (!routeInfo || routeInfo.maxField <= stamp) return { ...value }
    const row = {}
    for (const field in value) {
      if ((routeInfo.fields?.[field] ?? 0) <= stamp) row[field] = value[field]
    }
    return row
  }

  async function decode(value, stamp, view) {
    let op
    try {
      op = spec.dispatch.decode(value)
    } catch (err) {
      if (err?.code !== 'HANDLER_NOT_FOUND_BY_ID') throw err
      throw CeroError.REFUSED('route', `${err.message}: a route this build does not know`)
    }
    if (op.name === upgrade) return op
    const routeInfo = routeMeta.get(op.name)
    const routeSince = routeInfo ? routeInfo.routeSince : (since?.routes[op.name] ?? 0)
    must(!(routeSince > stamp), 'route', `${op.name} is newer than its op`)
    if (!routeInfo || routeInfo.maxField <= stamp) return op
    const row = routeInfo.name ? await storedOf(view, routeInfo.name, op.value.id) : null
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
          ? crypto.hash([node.key, c.encode(c.uint, node.length), node.value])
          : crypto.hash([ctx.key, ctx.raw])
      }
      for (;;) {
        const id = z32.encode(crypto.hash([seed, c.encode(c.uint, count++)]).subarray(0, 16))
        if (!(await rowOf(view, name, id))) return id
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
      get: (ref, query) => read(ctx.view, refName(ref), query),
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
        return write(name, verb, row, stamp({ ...was, ...row }, was?.createdAt, ctx.ts))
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
        verdict = await fn(hookCtx)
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

  async function save(ctx, op, name, row, { stored, who } = {}) {
    const registered = pick(op, ctx)
    if (registered) stored ??= rowOf(ctx.view, col(name), row.id)
    const meta = { op, name, id: row.id, row, existing: registered ? await stored : null }
    if (registered?.before.length) stored = undefined
    return hooked(registered, meta, ctx, (r) => insert(ctx.view, name, r, stored), { who })
  }

  async function seat(ctx, writer, memberId, ts, deviceKey, proof, verified) {
    const id = keyId(writer)
    const keys = Identity.chain(verified).slice(1)
    return save(ctx, 'put', 'devices', {
      id,
      memberId,
      createdAt: ts,
      updatedAt: ts,
      key: deviceKey,
      proof: proof ?? (await getDevice(ctx.view, id))?.proof ?? null,
      chain: keys.length ? b4a.concat(keys) : null
    })
  }

  async function drop(ctx, name, id) {
    const registered = pick('del', ctx)
    const existing = registered ? await rowOf(ctx.view, col(name), id) : null
    await hooked(existing ? registered : null, { op: 'del', name, id, existing }, ctx, () =>
      deleteRow(ctx.view, col(name), id)
    )
  }

  const requireWrite = async (ctx) => {
    const who = await author(ctx)
    must(can(who.role, WRITE), 'write')
    return who
  }
  const requireOwn = (who, existing) =>
    must(
      existing?.memberId == null || existing.memberId === who.memberId || can(who.role, REMOVE),
      'own'
    )

  const load = async (ctx, name, id, single, needed) => {
    const path = col(name)
    let stored = null
    if (needed) stored = single ? ctx.view.findOne(path, {}) : rowOf(ctx.view, path, id)
    const who = await together(requireWrite(ctx), stored)
    return { path, who, stored, existing: await stored }
  }

  const upsert = (name, kind, own) => async (op, ctx) => {
    const single = kind !== COLLECTION
    const registered = single ? pick('set', ctx) : null
    const { path, who, stored, existing } = await load(
      ctx,
      name,
      op.id,
      single,
      !single || registered
    )
    op.memberId = who.memberId
    if (single) {
      return hooked(
        registered,
        { op: 'set', name, row: op, existing },
        ctx,
        (row) => {
          checkFiles(name, row)
          return ctx.view.insert(path, row)
        },
        { who }
      )
    }
    if (own) requireOwn(who, existing)
    await save(ctx, 'put', name, op, { stored, who })
  }

  const update = (name, own) => async (op, ctx) => {
    const { who, existing } = await load(ctx, name, op.id, false, true)
    if (!existing) return
    if (own) requireOwn(who, existing)
    await save(
      ctx,
      'set',
      name,
      { ...existing, ...op, memberId: who.memberId },
      { stored: existing, who }
    )
  }

  const remove =
    (name, own, single = false) =>
    async (op, ctx) => {
      const registered = pick('del', ctx)
      const { path, who, existing } = await load(ctx, name, op.id, single, own || registered)
      if (own) requireOwn(who, existing)
      const meta = single ? { op: 'del', name, existing } : { op: 'del', name, id: op.id, existing }
      return hooked(registered, meta, ctx, () => ctx.view.delete(path, single ? {} : op), { who })
    }

  const add = (verb, fn) =>
    router.add(`@${ns}/${verb}`, async (op, ctx) => {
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

  async function stands(view, [identity, ...keys], telling) {
    const memberId = keyId(identity)
    const told = await rowOf(view, removals, toldId(memberId))
    const removed = [...keysOf(told?.removed), ...keysOf(telling?.removed)]
    let cutAt = -1
    for (let i = 0; i < keys.length; i++) {
      const removal = await rowOf(view, removals, keyId(keys[i]))
      if (removal && removal.by !== memberId) return false
      if (removal || has(removed, keys[i])) cutAt = i
    }
    if (cutAt < 0) return true
    const standing = root
      ? (await memberDevices(view, memberId)).filter((d) => d.key).map((d) => d.key)
      : keysOf(telling ? telling.standing : told?.standing)
    return keys.slice(cutAt + 1).some((k) => has(standing, k))
  }

  const requestStands = (view, row) => stands(view, [row.identity, ...chainOf(row)])

  async function sat(view, { identity, key: deviceKey }) {
    const devices = await memberDevices(view, keyId(identity))
    return devices.some((d) => d.key && b4a.equals(d.key, deviceKey))
  }

  async function promised(view, identity) {
    return (await allRows(view, requests))
      .filter((row) => row.promised && b4a.equals(row.identity, identity))
      .sort((a, b) => a.index - b.index)
  }

  async function forget(ctx, row) {
    if (!row) return
    await drop(ctx, 'requests', row.id)
    if (row.promised) await owe(ctx.view)
  }

  async function refuse(
    ctx,
    { id, reply, expires, invite, identity = null },
    reason,
    last = false
  ) {
    if (await rowOf(ctx.view, requests, id)) return
    if (last) {
      for (const row of await allRows(ctx.view, refusals)) {
        const same = identity ? row.identity && b4a.equals(row.identity, identity) : row.spent
        if (row.invite === invite && same) await deleteRow(ctx.view, refusals, row.id)
      }
    }
    await ctx.view.insert(refusals, {
      id,
      reply,
      reason,
      expires,
      invite,
      spent: last && !identity,
      identity
    })
  }

  async function withdraw(ctx, row) {
    if (!row?.promised || (await sat(ctx.view, row))) return forget(ctx, row)
    await forget(ctx, row)
    await refuse(ctx, row, 'removed')
  }

  async function withdrawMatching(ctx, matches) {
    for (const row of await allRows(ctx.view, requests)) {
      if ((!row.admitted || row.promised) && (await matches(row))) await withdraw(ctx, row)
    }
  }

  async function clearSeat(ctx, id) {
    await ctx.host.removeWriter(hid.decode(id))
    await drop(ctx, 'devices', id)
    await deleteRow(ctx.view, asks, id)
  }

  async function evictDevice(ctx, id, forgetRequest = true) {
    await clearSeat(ctx, id)
    await owe(ctx.view)
    if (forgetRequest) await forget(ctx, await rowOf(ctx.view, requests, id))
    else await drop(ctx, 'requests', id)
  }

  async function spend(ctx, invite, reason) {
    await drop(ctx, 'invites', invite.id)
    await ctx.view.insert(spent, {
      id: invite.id,
      reason,
      expires: invite.expires || 0,
      secret: invite.secret,
      confirm: invite.confirm
    })
    if (invite.to && reason !== 'spent') await owe(ctx.view)
    for (const request of await allRows(ctx.view, requests)) {
      if (request.invite !== invite.id) continue
      const kept =
        request.admitted &&
        (!request.promised ||
          reason === 'spent' ||
          (reason === 'removed' && (request.accepted || (await sat(ctx.view, request)))))
      if (kept) continue
      await forget(ctx, request)
      await refuse(ctx, request, reason)
    }
  }

  async function shut(ctx) {
    for (const invite of await allRows(ctx.view, invites)) {
      if (invite.secret && !invite.confirm) await spend(ctx, invite, 'removed')
    }
    for (const row of await allRows(ctx.view, requests)) {
      if (
        !row.promised ||
        row.accepted ||
        (await rowOf(ctx.view, invites, row.invite)) ||
        (await rowOf(ctx.view, spent, row.invite))?.confirm ||
        (await sat(ctx.view, row))
      ) {
        continue
      }
      await withdraw(ctx, row)
    }
  }

  async function unseat(ctx, id, device) {
    const { memberId: by, role } = await author(ctx)
    if (device?.memberId !== by) {
      const targetRole = device?.memberId
        ? (await getMember(ctx.view, device.memberId))?.role
        : null
      must(can(role, REMOVE) && (!targetRole || outranks(role, targetRole)), 'remove')
    }
    const mayRemove = can(role, REMOVE)
    if (device?.key) await recordRemoval(ctx, keyId(device.key), by, { spent: mayRemove })
    if (device) {
      await evictDevice(ctx, id)
      if (device.key) await withdrawMatching(ctx, (row) => has(chainOf(row), device.key))
      if (mayRemove) await shut(ctx)
    } else {
      await clearSeat(ctx, id)
      await withdraw(ctx, await rowOf(ctx.view, requests, id))
    }
  }

  add('add-writer', async (op, ctx) => {
    if (!isKey(op.master) || !isKey(op.writer) || !ctx.key || !b4a.equals(op.writer, ctx.key)) {
      return
    }
    const signed = Identity.verify(op.proof, admission(ctx.dbKey, op.writer, ctx.key), op.master)
    if (!signed) return
    must(await stands(ctx.view, Identity.chain(op.proof)), 'removed')
    const { genesis } = ctx.host
    const memberId = keyId(op.master)
    const ts = op.ts || 0
    const known = await getMember(ctx.view, memberId)
    const made = genesis ? [] : await promised(ctx.view, op.master)
    const mine = made.find((row) => b4a.equals(row.key, signed.device))
    must(genesis || can(known?.role, INVITE) || (known ? mine : made[0]), 'invite')
    must(
      (!op.memberId || op.memberId === memberId) &&
        !(await boundElsewhere(ctx.view, op.writer, memberId)),
      'member'
    )
    const role = known ? known.role : made[0]?.role
    if (role && !known) {
      await save(ctx, 'put', 'members', {
        id: memberId,
        key: op.writer,
        role,
        createdAt: ts,
        updatedAt: ts
      })
    }
    if (genesis || can(role, WRITE)) await seatWriter(ctx, op.writer)
    await seat(ctx, op.writer, memberId, ts, signed.device, linkOf(mine?.proof), op.proof)
  })

  add('del-writer', async (op, ctx) => {
    if (!isKey(op.writer)) return
    const id = keyId(op.writer)
    await unseat(ctx, id, await getDevice(ctx.view, id))
  })

  add('revoke', async (op, ctx) => {
    let chain = null
    if (ctx.key) {
      const device = await getDevice(ctx.view, writerIdOf(ctx))
      if (device?.memberId && device.key) {
        chain = seatChain(device)
      } else {
        const proofChain = Identity.chain(op.proof)
        if (
          Identity.verify(op.proof, admission(ctx.dbKey, ctx.key, ctx.key), proofChain[0]) &&
          (await getMember(ctx.view, keyId(proofChain[0])))
        ) {
          chain = proofChain
        }
      }
    }
    must(chain, 'device')
    must(await stands(ctx.view, chain), 'removed')
    const memberId = keyId(chain[0])
    const id = toldId(memberId)
    const told = await rowOf(ctx.view, removals, id)
    const before = keysOf(told?.removed)
    const added = keysOf(op.removed).filter((key) => !has(before, key))
    const removed = [...before, ...added]
    const mine = (await memberDevices(ctx.view, memberId)).filter((d) => d.key)
    const own = chain[chain.length - 1]
    must(
      mine.some((d) => b4a.equals(d.key, own)) || has(keysOf(op.standing), own),
      'revoke',
      'a device tells itself standing'
    )
    must(
      added.length <= MAX_REMOVED || ctx.host.genesis,
      'revoke',
      `at most ${MAX_REMOVED} new device keys removed per telling`
    )
    let uncovered = false
    for (const key of told?.spent ? added : removed) {
      if (!(await rowOf(ctx.view, removals, keyId(key)))?.spent) uncovered = true
    }
    const spends = uncovered && can(await roleOf(ctx), REMOVE)
    await ctx.view.insert(removals, {
      id,
      index: 0,
      by: memberId,
      removed: b4a.concat(removed),
      standing: b4a.concat(keysOf(op.standing)),
      spent: spends || !uncovered
    })
    if (added.length && !ctx.host.genesis) await owe(ctx.view)
    for (const device of mine) {
      if (!(await stands(ctx.view, seatChain(device)))) await evictDevice(ctx, device.id)
    }
    await withdrawMatching(ctx, async (row) => !(await requestStands(ctx.view, row)))
    if (spends) await shut(ctx)
  })

  add('add-member', async (op, ctx) => {
    if (!isKey(op.key) || (await getMember(ctx.view, op.id))) return
    must(ctx.host.genesis && isIdentity(op.id), 'member')
    await save(ctx, 'put', 'members', op)
  })

  add('set-member', async (op, ctx) => {
    const existing = await getMember(ctx.view, op.id)
    if (!existing) return
    const { memberId, role } = await author(ctx)
    const isSelf = op.id === memberId
    const ranks = Boolean(op.role) && op.role !== existing.role
    if (!isSelf && !ranks) return
    must(
      !isSelf || can(existing.role, WRITE) || !((since?.routes[`@${ns}/ask-key`] ?? 0) > ctx.stamp),
      'route',
      'a reader writes her row in a room at a newer version'
    )
    let next
    if (!isSelf) {
      next = { ...existing }
    } else if (can(existing.role, WRITE)) {
      next = { ...op }
    } else {
      next = {
        ...existing,
        ...('name' in op && { name: op.name }),
        ...('avatar' in op && { avatar: op.avatar })
      }
    }
    Object.assign(next, {
      key: existing.key,
      role: existing.role,
      createdAt: existing.createdAt,
      updatedAt: op.updatedAt || existing.updatedAt
    })

    let ranked = false
    if (ranks) {
      if (!isRank(op.role)) throw CeroError.INVALID(`'${op.role}' is not a role`)
      if (existing.role === OWNER && (await orphans(ctx.view, op.id))) {
        throw CeroError.INVALID(
          'the last owner cannot be demoted: make another member an owner first'
        )
      }
      next.role = op.role
      ranked = can(role, ASSIGN) && grants(role, op.role) && outranks(role, existing.role)
    }
    let row
    if (ranks) {
      row = await hooked(
        pick('set', ctx),
        { op: 'set', name: 'members', id: op.id, row: next, existing, ranked },
        ctx,
        (member) => insert(ctx.view, 'members', member),
        { rule: 'assign' }
      )
    } else {
      row = await save(ctx, 'set', 'members', next)
    }
    const writes = can(row.role, WRITE)
    if (can(existing.role, WRITE) === writes) return
    const seats = (await memberDevices(ctx.view, row.id)).map((d) => hid.decode(d.id))
    if (writes) {
      for (const key of seats) await seatWriter(ctx, key)
    } else {
      const writers = row.key ? [row.key, ...seats] : seats
      for (const key of writers) await ctx.host.removeWriter(key)
    }
  })

  add('del-member', async (op, ctx) => {
    const existing = await getMember(ctx.view, op.id)
    if (!existing) {
      if ((await rowOf(ctx.view, removals, leftId(op.id))) && can(await roleOf(ctx), REMOVE)) {
        await shut(ctx)
      }
      return
    }
    const { memberId: by, role } = await author(ctx)
    const leaving = op.id === by
    if (existing.role === OWNER && (await orphans(ctx.view, op.id))) {
      throw CeroError.INVALID(
        `the last owner cannot ${leaving ? 'leave' : 'be removed'}: make another member an owner first`
      )
    }
    await hooked(
      pick('del', ctx),
      {
        op: 'del',
        name: 'members',
        id: op.id,
        existing,
        ...(leaving ? {} : { ranked: can(role, REMOVE) && outranks(role, existing.role) })
      },
      ctx,
      async () => {
        if (existing.key) await ctx.host.removeWriter(existing.key)
        for (const device of await memberDevices(ctx.view, op.id)) {
          await evictDevice(ctx, device.id, false)
        }
        for (const row of await promised(ctx.view, hid.decode(op.id))) await withdraw(ctx, row)
        await deleteRow(ctx.view, membersCol, op.id)
      },
      leaving ? undefined : { rule: 'remove' }
    )
    await recordRemoval(ctx, leaving ? leftId(op.id) : op.id, by)
    if (!leaving) await shut(ctx)
  })

  add('rotate-key', async (op, ctx) => {
    let decoded = null
    if (op.wrapped?.byteLength) {
      try {
        decoded = c.decode(wraps, op.wrapped)
      } catch {}
    }
    if (
      !decoded ||
      op.commit?.byteLength !== 32 ||
      !Number.isInteger(op.stamp) ||
      op.stamp <= 0 ||
      op.stamp > 0xffffffff
    ) {
      return
    }
    const role = await roleOf(ctx)
    const aside = !can(role, REMOVE)
    must(
      !aside || (can(role, WRITE) && (await hasSince(ctx.view, 'epoch', 'aside'))),
      'rotate',
      'rotate requires the remove permission'
    )
    const taken = (await allRows(ctx.view, epochsCol)).find((r) => r.stamp === op.stamp)
    if (taken && (aside || !taken.aside)) return
    if (taken) await ctx.view.delete(epochsCol, { epoch: taken.epoch })
    const row = {
      epoch: await bump(ctx.view, EPOCHS),
      stamp: op.stamp,
      wrapped: op.wrapped,
      createdAt: op.createdAt || 0,
      commit: op.commit,
      aside
    }
    await ctx.view.insert(epochsCol, row)
    if (!aside) {
      let seats = null
      let outsider = false
      for (const { id } of decoded) {
        if ((await getDevice(ctx.view, id)) || (await rowOf(ctx.view, requests, id))?.promised) {
          continue
        }
        if (!seats) {
          seats = new Set()
          for (const { keys } of await allRows(ctx.view, invites)) {
            for (const key of keysOf(keys)) seats.add(keyId(key))
          }
        }
        if (!seats.has(id)) {
          outsider = true
          break
        }
      }
      await owe(ctx.view, outsider ? 1 : 0)
    }
    ctx.touched?.push(EPOCHS)
    ctx.epochs?.push(row)
  })

  add('upgrade', async (op, ctx) => {
    must(ctx.host.genesis || RANK[await roleOf(ctx)] >= RANK[ADMIN], 'upgrade')
    if (op.version > (await versionOf(ctx.view))) {
      await ctx.view.insert(countersCol, { name: VERSION, value: op.version })
    }
  })

  add('del-device', async (op, ctx) => {
    const device = await getDevice(ctx.view, op.id)
    if (device) await unseat(ctx, op.id, device)
  })

  const bind = async (ctx) => {
    const { memberId } = await author(ctx)
    must(memberId, 'member')
    return memberId
  }
  const selfOnly = (op, ctx) => must(ctx.key && op.id === writerIdOf(ctx), 'device')

  const saveSelfDevice = async (verb, op, ctx, existing, extra) => {
    selfOnly(op, ctx)
    await save(ctx, verb, 'devices', {
      ...op,
      memberId: await bind(ctx),
      key: existing?.key,
      chain: existing?.chain,
      ...extra
    })
  }
  add('add-device', async (op, ctx) =>
    saveSelfDevice('put', op, ctx, await getDevice(ctx.view, op.id))
  )
  add('set-device', async (op, ctx) => {
    const existing = await getDevice(ctx.view, op.id)
    const ts = op.updatedAt || 0
    const writerId = writerIdOf(ctx)
    if (writerId && existing && op.id !== writerId) {
      const by = await getDevice(ctx.view, writerId)
      must(by?.memberId && by.memberId === existing.memberId, 'device')
      must(!existing.key || (await stands(ctx.view, seatChain(existing))), 'removed')
      return save(ctx, 'set', 'devices', { ...existing, name: op.name, updatedAt: ts })
    }
    await saveSelfDevice('set', op, ctx, existing, {
      createdAt: existing?.createdAt || op.createdAt || ts,
      updatedAt: ts
    })
  })

  add('ask-key', async (op, ctx) => {
    selfOnly(op, ctx)
    if (!isKey(op.reply)) return
    await bind(ctx)
    ctx.touched?.push(ASKS)
    await ctx.view.insert(asks, { id: op.id, reply: op.reply })
  })
  add('del-owed', async (op, ctx) => {
    selfOnly(op, ctx)
    ctx.touched?.push(ASKS)
    await ctx.view.delete(asks, op)
  })

  add('add-pass', async (op, ctx) => {
    const stored = rowOf(ctx.view, passes, op.id)
    const who = await together(requireWrite(ctx), stored)
    must(op.pass.byteLength <= MAX_PASS && !(await stored), 'pass')
    ctx.touched?.push(PASSES)
    await ctx.view.insert(passes, { ...op, by: who.memberId })
  })
  add('del-pass', async (op, ctx) => {
    const row = await rowOf(ctx.view, passes, op.id)
    if (!row) return
    const { memberId, role } = await author(ctx)
    must(memberId && (memberId === row.to || memberId === row.by || can(role, REMOVE)), 'pass')
    ctx.touched?.push(PASSES)
    await deleteRow(ctx.view, passes, op.id)
  })

  const named = ({ keys, to, secret, confirm, reuse }) =>
    !keys?.byteLength || (to && secret && !confirm && !reuse && keys.byteLength <= MAX_PASS)

  add('add-invite', async (op, ctx) => {
    const stored = rowOf(ctx.view, invites, op.id)
    const who = await together(requireWrite(ctx), stored)
    must(!(await stored) && grants(who.role, op.role) && named(op), 'invite')
    await save(ctx, 'put', 'invites', op, { stored, who })
  })
  add('set-invite', async (op, ctx) => {
    const role = await roleOf(ctx)
    const existing = await rowOf(ctx.view, invites, op.id)
    if (!existing) return
    const next = { ...existing, ...op }
    must(can(role, REMOVE) && grants(role, next.role) && named(next), 'invite')
    await save(ctx, 'set', 'invites', next)
  })
  add('del-invite', async (op, ctx) => {
    const role = await roleOf(ctx)
    const existing = await rowOf(ctx.view, invites, op.id)
    if (existing) {
      must(can(role, REMOVE) && grants(role, existing.role), 'invite')
      return spend(ctx, existing, 'revoked')
    }
    const record = await rowOf(ctx.view, spent, op.id)
    if (!record) return
    must(can(role, REMOVE), 'invite')
    if (record.expires && record.expires <= (ctx.ts || 0)) await deleteRow(ctx.view, spent, op.id)
  })

  const requestRow = (invite, identity, deviceKey, writer, reply, ts) => ({
    id: keyId(writer),
    identity,
    key: deviceKey,
    invite: invite.id,
    role: invite.role,
    reply,
    expires: invite.expires || 0,
    createdAt: ts
  })

  async function admit(
    ctx,
    { invite, identity, memberId, key: deviceKey, writer, reply, role, ts, proof, link = false }
  ) {
    memberId ??= keyId(identity)
    identity ??= hid.decode(memberId)
    must(!(await boundElsewhere(ctx.view, writer, memberId)), 'member')
    let member = (await getMember(ctx.view, memberId)) ?? null
    if (!member && !link && !invite.secret) {
      member = await save(ctx, 'put', 'members', {
        id: memberId,
        key: writer,
        role,
        createdAt: ts,
        updatedAt: ts
      })
    }
    let extra = null
    if (invite.secret) {
      const accepted = !!invite.confirm && (await hasSince(ctx.view, 'request', 'accepted'))
      extra = { promised: true, proof, ...(accepted && { accepted }) }
    } else {
      if (can(member.role, WRITE)) await seatWriter(ctx, writer)
      await seat(ctx, writer, memberId, ts, deviceKey, link ? proof : null, proof)
    }
    await save(ctx, 'put', 'requests', {
      ...requestRow(invite, identity, deviceKey, writer, reply, ts),
      role: link ? member.role : role,
      admitted: true,
      ...extra
    })
    if (!invite.reuse) await spend(ctx, invite, 'spent')
  }

  const turnAway = (ctx, id, join, invite, reason, last, identity = null) =>
    refuse(
      ctx,
      { id, reply: join.reply, expires: invite.expires || 0, invite: invite.id, identity },
      reason,
      last
    )

  add('join', async (op, ctx) => {
    let pair = room()
    if (op.invite) {
      const id = b4a.toHex(op.invite)
      const row = (await rowOf(ctx.view, invites, id)) ?? (await rowOf(ctx.view, spent, id))
      pair = row?.secret ? keyPair(row.secret) : null
    }
    let join = null
    if (pair && op.box?.byteLength) {
      try {
        const plain = crypto.decrypt(op.box, pair)
        const decoded = plain && c.decode(Join, plain)
        if (decoded && (!op.invite || b4a.equals(decoded.invite, op.invite))) join = decoded
      } catch {}
    }
    if (!join || !ctx.key || !Invite.proven(join.invite, ctx.key, join.signature)) return
    const signed = Identity.verify(join.proof, joining(ctx.dbKey, join.invite, ctx.key, join.reply))
    if (!signed) return
    const id = writerIdOf(ctx)
    const inviteId = b4a.toHex(join.invite)
    const invite = await rowOf(ctx.view, invites, inviteId)
    const record = invite ?? (await rowOf(ctx.view, spent, inviteId))
    if (record?.secret && !op.invite) return
    if (!invite) {
      if (!record) return
      const last = await hasSince(ctx.view, 'invite', 'secret')
      return turnAway(ctx, id, join, record, record.reason, last)
    }
    const ts = join.ts || 0
    const memberId = keyId(signed.identity)
    const known = await getMember(ctx.view, memberId)
    const removal = known ? null : await rowOf(ctx.view, removals, memberId)
    if (
      (removal && (invite.index ?? 0) <= removal.index) ||
      !(await stands(ctx.view, Identity.chain(join.proof)))
    ) {
      const last = await hasSince(ctx.view, 'refusal', 'identity')
      return turnAway(ctx, id, join, invite, 'removed', last, last ? signed.identity : null)
    }
    if (invite.to && invite.to !== memberId) {
      return turnAway(ctx, id, join, invite, 'denied', true, signed.identity)
    }
    await deleteRow(ctx.view, refusals, id)
    const gone = known ? null : await rowOf(ctx.view, removals, leftId(memberId))
    if ((invite.confirm || (gone && (invite.index ?? 0) <= gone.index)) && !known) {
      if ((await rowOf(ctx.view, requests, id))?.promised) await owe(ctx.view)
      return save(ctx, 'put', 'requests', {
        ...requestRow(invite, signed.identity, signed.device, ctx.key, join.reply, ts),
        proof: join.proof
      })
    }
    await admit(ctx, {
      invite,
      identity: signed.identity,
      key: signed.device,
      writer: ctx.key,
      reply: join.reply,
      role: invite.role,
      ts,
      proof: join.proof
    })
  })

  add('accept', async (op, ctx) => {
    const waiting = await rowOf(ctx.view, requests, op.id)
    if (!waiting || waiting.admitted) return
    const live = await rowOf(ctx.view, invites, waiting.invite)
    const invite =
      live && (await hasSince(ctx.view, 'request', 'accepted')) ? { ...live, confirm: true } : live
    const { memberId, role: authorRole } = await author(ctx)
    const role = op.role || invite?.role
    must(
      invite && can(authorRole, INVITE) && grants(authorRole, role) && grants(invite.role, role),
      'invite'
    )
    const { identity, key: deviceKey, reply, proof, createdAt: ts = 0 } = waiting
    must(await requestStands(ctx.view, waiting), 'removed')
    const writer = hid.decode(op.id)
    if (op.proof) {
      const linked = Identity.verify(op.proof, null, hid.decode(memberId))
      must(linked && b4a.equals(linked.device, deviceKey), 'device')
      must(await stands(ctx.view, Identity.chain(op.proof)), 'removed')
      return admit(ctx, {
        invite,
        memberId,
        key: deviceKey,
        proof: op.proof,
        writer,
        reply,
        ts,
        link: true
      })
    }
    await admit(ctx, { invite, identity, key: deviceKey, writer, reply, role, ts, proof })
  })

  add('deny', async (op, ctx) => {
    const row = await rowOf(ctx.view, requests, op.id)
    if (!row || (row.admitted && !row.promised)) return
    const [permission, rule] = row.promised ? [REMOVE, 'remove'] : [INVITE, 'invite']
    must(can(await roleOf(ctx), permission), rule)
    if (row.promised && (await sat(ctx.view, row))) return drop(ctx, 'requests', row.id)
    await forget(ctx, row)
    await refuse(ctx, row, op.reason || '')
  })

  add('cancel-join', async (op, ctx) => {
    selfOnly(op, ctx)
    const row = await rowOf(ctx.view, requests, op.id)
    if (row && !row.admitted) await drop(ctx, 'requests', row.id)
  })

  const joinsOnly = () => must(false, 'request')
  add('add-request', joinsOnly)
  add('set-request', joinsOnly)

  add('del-request', async (op, ctx) => {
    const role = await roleOf(ctx)
    must(can(role, INVITE), 'invite')
    const row = await rowOf(ctx.view, requests, op.id)
    if (!row) return
    const open = row.promised && !(await sat(ctx.view, row))
    must(!open || can(role, REMOVE) || !(await requestStands(ctx.view, row)), 'remove')
    await drop(ctx, 'requests', op.id)
    if (open) await owe(ctx.view)
  })

  add('del-refusal', async (op, ctx) => {
    must(can(await roleOf(ctx), INVITE), 'invite')
    await deleteRow(ctx.view, refusals, op.id)
  })

  const putFile = upsert('files', COLLECTION, true)
  add('add-file', (op, ctx) =>
    putFile({ id: op.id, name: op.name ?? null, stamp: op.stamp ?? 0, from: op.from ?? null }, ctx)
  )
  add('set-file', update('files', true))
  add('del-file', remove('files', true))

  const heldHandle = (write) => async (op, ctx) => {
    const was = await rowOf(ctx.view, col('handles'), op.id)
    if (!op.state) {
      if (was) {
        Object.assign(op, {
          reason: was.reason,
          by: was.by,
          invite: was.invite,
          writer: was.writer
        })
      }
      op.state = was?.state || 'in'
    }
    must(moves(was, op), 'state')
    return write(op, ctx)
  }
  add('add-handle', heldHandle(upsert('handles', COLLECTION, false)))
  add('set-handle', heldHandle(update('handles', false)))
  add('del-handle', async (op, ctx) => {
    must(!UNSETTLED.has((await rowOf(ctx.view, col('handles'), op.id))?.state), 'state')
    return remove('handles', false)(op, ctx)
  })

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
      add(`set-${name}`, upsert(name, SINGLE, false))
      add(`del-${name}`, remove(name, false, true))
    } else {
      add(`set-${name}`, update(name, info.own))
      add(`add-${name}`, upsert(name, COLLECTION, info.own))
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
      const dbKey = key()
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
      let writerKey = null
      let writerId = null
      const onAuthDirty = () => {
        authDirty = true
        roleCache.clear()
      }

      for (const node of nodes) {
        version ??= await versionOf(tx)
        const stamp = Math.min(node.version, version)
        if (stamp > contract()) {
          onskip(stamp)
          continue
        }
        try {
          const op = await decode(node.value, stamp, tx)
          if (op.name === upgrade) version = null
          if (!writerKey || !b4a.equals(writerKey, node.key)) {
            writerKey = node.key
            writerId = node.key ? keyId(node.key) : null
          }
          await router.dispatch(op, {
            view: tx,
            host: deferred,
            key: node.key,
            writerId,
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
      const own = build()
      const ours = !before || (before[0] === own[0] && before[1] === own[1] && before[2] === own[2])
      for (let i = 0; ours && i < BUILT.length; i++) {
        if (before?.[i] !== own[i]) {
          await tx.insert(countersCol, { name: BUILT[i], value: own[i] })
        }
      }
      version ??= await versionOf(tx)
      await tx.flush()
      if (changed) for (const name of touched) touch(name)
      for (const [fn, args] of calls) await host[fn](...args)
      for (const row of epochs) {
        try {
          await onepoch(row)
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
      if (!authDirty && nodes.length > 0) {
        const last = nodes[nodes.length - 1]
        const lastWriterId = writerKey && b4a.equals(writerKey, last.key) ? writerId : null
        const info = lastWriterId ? roleCache.get(lastWriterId) : null
        if (info && RANK[info.role] >= RANK[ADMIN]) {
          vouched = { key: last.key, length: last.length }
        }
      }
      return { landed, ops: decodedOps, changed, vouched, version }
    }
  }
}
