import b4a from 'b4a'
import c from 'compact-encoding'
import crypto from 'hypercore-crypto'
import z32 from 'z32'
import hid from 'hypercore-id-encoding'

import * as C from '../lib/constants.js'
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
import { keyId } from '../lib/ids.js'
import { getEncoding } from '../lib/spec/index.js'
import { decodeId } from '../blobs/codec.js'
import { Identity } from '../identity/index.js'
import { Invite } from '../pairing/invite.js'
import { keyPair } from '../mailbox/inbox.js'
import { wraps } from './encryption.js'

const Join = getEncoding('@cero/join')
// wire fields are variable-length: reject wrong sizes before sodium and hid throw on them
const isKey = (b) => b?.byteLength === 32
const MAX_REMOVED = 64
// on its way in: such a row is not deleted. A leave ends by deleting its row
const UNSETTLED = new Set(['asking', 'joining'])
// member and device have their own set handlers, every other collection upserts via add-
export const BESPOKE = new Set(['member', 'device'])

// the request type of each of Cero's routes that writes no ref's row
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

// where an identity stands in a handle, and where each state leads: one with none is over
const STATES = {
  asking: ['joining', 'denied', 'expired', 'cancelled'],
  joining: ['in', 'denied'],
  in: ['leaving', 'removed'],
  leaving: ['left', 'removed'],
  left: [],
  removed: [],
  denied: [],
  expired: [],
  cancelled: []
}

// every op that writes a member or device row: each drops the roles apply kept, and one missing here makes devices disagree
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

// the device keys a request stands on: its own, and those of the chain its join proved or a link
// wrote for it
export const chainOf = ({ key, proof }) => [...Identity.chain(proof).slice(1), key]
// the chain a link wrote, which a seat keeps and an answer carries: a join's proof signs its join,
// and alone verifies as nothing
export const linkOf = (proof) => (Identity.verify(proof, null) ? proof : null)
// a member who left, apart from one removed and from a revoked device, in the removals: ids never hold ':'
export const leftId = (memberId) => `left:${memberId}`
// what an identity's devices told a room of its device keys, in the removals too
export const toldId = (memberId) => `told:${memberId}`
// the chain a seat stands on, its identity first
export const seatChain = (device) => [
  hid.decode(device.memberId),
  ...keysOf(device.chain),
  device.key
]

/**
 * 32-byte keys back to back, or none when they are not that.
 *
 * @param {Uint8Array | null} [buf]
 * @returns {Uint8Array[]}
 */
export function keysOf(buf) {
  if (!buf?.byteLength || buf.byteLength % 32) return []
  const out = new Array(buf.byteLength >> 5)
  for (let i = 0; i < out.length; i++) out[i] = buf.subarray(i << 5, (i + 1) << 5)
  return out
}

const has = (keys, key) => keys.some((k) => b4a.equals(k, key))

/**
 * Refuses the op unless `ok`: a refusal discards the writer's batch on every peer.
 *
 * @param {unknown} ok
 * @param {string} rule  The rule a refusal names.
 * @param {string} [msg]
 */
function must(ok, rule, msg) {
  if (!ok) throw CeroError.REFUSED(rule, msg)
}

// the first of reads started together, once all settled: none runs on past a refusal, and each
// of the others throws where it is awaited, as it would read one after another
async function together(read, ...others) {
  await Promise.allSettled([read, ...others])
  return read
}

// a handles row with no state is `in`. One that is over is asked again under another invite, and
// a denied one is let in under its own, by another device of the identity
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

  const colMap = new Map()
  const col = (name) => colMap.get(name) ?? colMap.set(name, `@${ns}/${name}`).get(name)
  const countersCol = col(C.COUNTERS)
  const removals = col(C.REMOVALS)
  const refusals = col(C.REFUSALS)
  const spent = col(C.SPENT)
  const asks = col(C.ASKS)
  const passes = col(C.PASSES)
  const membersCol = col('members')
  const devicesCol = col('devices')
  // any WRITE member mints an invite, its rank capped at admission; an existing row is never
  // overwritten, and altering or revoking one needs REMOVE
  const invites = col('invites')
  const requests = col('requests')
  const epochsCol = col(C.EPOCHS)
  const upgrade = `@${ns}/upgrade`

  const all = (view, cpath) => view.find(cpath, {}).toArray()
  const rowOf = (view, cpath, id) => view.get(cpath, { id })
  const delRow = (view, cpath, id) => view.delete(cpath, { id })
  const getMember = (view, id) => rowOf(view, membersCol, id)
  const getDevice = (view, id) => rowOf(view, devicesCol, id)
  const memberDevices = async (view, mid) =>
    (await all(view, devicesCol)).filter((d) => d.memberId === mid)
  // always an indexer: autobee gc's caught-up non-indexer sessions and they miss later appends
  const seatWriter = (ctx, writer) => ctx.host.addWriter(writer, { isIndexer: true })

  const fileFields = new Map([['files', ['id']]])
  // each route's request type, and for a ref's add and set the ref its row is stored in; with it
  // the ref or action each route writes, as a refusal names it
  const routeMeta = new Map()
  const addMeta = (route, type, name, thing = name) => {
    const fields = type ? since?.types[type] : null
    const entries = fields ? Object.entries(fields) : []
    let maxField = 0
    for (const [, ver] of entries) if (ver > maxField) maxField = ver
    routeMeta.set(route, {
      name,
      thing: thing ?? route,
      fields,
      routeSince: since?.routes[route] ?? 0,
      maxField,
      entries
    })
  }
  for (const [name, info] of Object.entries(refs)) {
    col(name)
    if (info.files?.length) fileFields.set(name, info.files)
    if (info.kind === C.ACTION) {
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
  // the roles cached at the last apply hold while the view stands at the head they were read at
  const sameHead = (view, head) =>
    lastView === view &&
    head &&
    lastHead &&
    head.length === lastHead.length &&
    b4a.equals(head.key, lastHead.key)

  // the writer's id, worked out once per run of nodes from one writer
  const idOf = (ctx) => ctx.writerId ?? (ctx.key ? keyId(ctx.key) : null)

  // the writer as the view stands, null for a core no member owns yet: a join, a claim, genesis
  async function author(ctx) {
    const wid = idOf(ctx)
    if (ctx.auth && wid) {
      const hit = ctx.auth.get(wid)
      if (hit !== undefined) return hit
    }
    const memberId = wid ? ((await getDevice(ctx.view, wid))?.memberId ?? null) : null
    const role = memberId ? ((await getMember(ctx.view, memberId))?.role ?? null) : null
    const res = role ? { memberId, role } : { memberId: null, role: null }
    if (ctx.auth && wid && role) ctx.auth.set(wid, res)
    return res
  }

  const roleOf = async (ctx) => (await author(ctx)).role
  // a writer stays with the member it was admitted for: nothing moves it to another
  const boundElsewhere = async (view, writer, memberId) => {
    const device = await getDevice(view, keyId(writer))
    return !!device && device.memberId !== memberId
  }
  // without this owner the others would have nobody who outranks them all
  const orphans = async (view, id) => {
    const others = (await all(view, membersCol)).filter((m) => m.id !== id)
    return others.length > 0 && !others.some((m) => m.role === C.OWNER)
  }

  async function bump(view, name) {
    const value = ((await view.get(countersCol, { name }))?.value ?? 0) + 1
    await view.insert(countersCol, { name, value })
    return value
  }
  // set where someone who may hold the keys is taken out, decided again by each rotation that lands
  const owe = (view, value = 1) => view.insert(countersCol, { name: C.OWED, value })
  // the database's version: its row, or the start for a database that never wrote one
  const versionOf = async (view) =>
    (await view.get(countersCol, { name: C.VERSION }))?.value ?? start
  // from the version whose `type` rows have `field`, whatever stamp an op carries
  const hasSince = async (view, type, field) =>
    since?.types[`@${ns}/${type}`]?.[field] <= (await versionOf(view))

  // the build that applied a view, as the view holds it: null for an empty view, nulls for one a
  // build from before the row applied
  const built = async (view) => {
    const row = await Promise.all(
      C.BUILT.map(async (name) => (await view.get(countersCol, { name }))?.value ?? null)
    )
    return row[0] === null && !(await view.findOne(devicesCol, {})) ? null : row
  }

  // a removal keeps how many invites were minted before it: an older one brings nobody back
  const recordRemoval = async (ctx, id, by, extra) => {
    const index = (await ctx.view.get(countersCol, { name: 'invites' }))?.value ?? 0
    await ctx.view.insert(removals, { id, index, by, ...extra })
  }

  // every reader decodes a file id it renders: one that does not decode never lands
  function checkFiles(name, row) {
    const fields = fileFields.get(name)
    if (!fields) return
    for (const f of fields) {
      if (row[f] == null) continue
      try {
        decodeId(row[f])
      } catch (err) {
        throw CeroError.REFUSED('file', err.message)
      }
    }
  }

  // `stored` is the row under the id, or its read, when the caller has it with nothing written since
  async function insert(view, name, op, stored) {
    checkFiles(name, op)
    if (name !== C.COUNTERS) {
      const existing = await (stored ?? (op.id != null ? view.get(col(name), op) : null))
      // an overwrite keeps when the row was first written, whatever the op carries
      if (existing?.createdAt) op.createdAt = existing.createdAt
      op.index = existing?.index ?? (await bump(view, name))
    }
    await view.insert(col(name), op)
  }

  // a ctx write runs no hooks: one writing its own ref would recurse
  const pick = (op, ctx) => {
    if (ctx.nested) return null
    const before = hooks('before', op)
    const after = hooks('after', op)
    return before.length || after.length ? { before, after } : null
  }

  const refName = (ref) => (typeof ref === 'string' ? ref : ref?.name)
  const isSingle = (name) => refs[name]?.kind === C.SINGLE
  // a name with no route, a counter or an epoch among them, fails to encode
  const verbOf = (name) => refs[name]?.verb || name
  const storedOf = (view, name, id) =>
    isSingle(name) ? view.findOne(col(name), {}) : rowOf(view, col(name), id)

  // the bytes a build at `stamp` writes; the upgrade is named at every version, as decode reads it
  function encode(route, value, stamp) {
    // a write naming what its stamp does not have is refused on its device: left out, it would be
    // lost without a word. A field is named by a value the encoding writes: nothing, false, 0 and ''
    // are how it reads where it was never written, so a row read and written back names none
    if (route !== upgrade) {
      const rm = routeMeta.get(route)
      if ((rm ? rm.routeSince : (since?.routes[route] ?? 0)) > stamp) {
        throw CeroError.UNSUPPORTED(`'${rm?.thing ?? route}'`)
      }
      if (rm && rm.maxField > stamp) {
        for (const [f, ver] of rm.entries) {
          if (ver > stamp && value?.[f]) throw CeroError.UNSUPPORTED(`'${f}' in '${rm.thing}'`)
        }
      }
    }
    return spec.dispatch.encode(route, value, { version: encodingVersions?.[stamp] })
  }

  // a row without the fields its stamp has none for, which apply keeps as stored
  function cut(route, value, stamp) {
    const rm = routeMeta.get(route)
    if (!rm || rm.maxField <= stamp) return { ...value }
    const out = {}
    for (const f in value) if ((rm.fields?.[f] ?? 0) <= stamp) out[f] = value[f]
    return out
  }

  // what the op's author could not name, decided from its stamp and the schema before any hook
  // sees it: a route newer than the stamp, or one this build does not know, refuses its batch on
  // every build, and a newer field keeps what is stored
  async function decode(value, stamp, view) {
    let op
    try {
      op = spec.dispatch.decode(value)
    } catch (err) {
      if (err?.code !== 'HANDLER_NOT_FOUND_BY_ID') throw err
      throw CeroError.REFUSED('route', `${err.message}: a route this build does not know`)
    }
    // the op that moves the version is named at every version, or nothing could move it
    if (op.name === upgrade) return op
    const rm = routeMeta.get(op.name)
    must(
      !((rm ? rm.routeSince : (since?.routes[op.name] ?? 0)) > stamp),
      'route',
      `${op.name} is newer than its op`
    )
    if (!rm || rm.maxField <= stamp) return op
    const row = rm.name ? await storedOf(view, rm.name, op.value.id) : null
    for (const [f, ver] of rm.entries) if (ver > stamp) op.value[f] = row?.[f] ?? null
    return op
  }

  // every peer mints the same ids: the node's seed and a count within it, past any id the
  // collection already holds, so no row written before can make a derived one an overwrite
  function mintId(ctx) {
    let n = 0
    let seed = null
    return async (view, name) => {
      if (!seed) {
        const nd = ctx.node
        seed = nd
          ? crypto.hash([nd.key, c.encode(c.uint, nd.length), nd.value])
          : crypto.hash([ctx.key, ctx.raw])
      }
      for (;;) {
        const id = z32.encode(crypto.hash([seed, c.encode(c.uint, n++)]).subarray(0, 16))
        if (!(await rowOf(view, name, id))) return id
      }
    }
  }

  // the operators developers know, bound to this op. A write is dispatched as the op's writer
  // would append it, so the same rank and `own` rules judge it
  function operators(ctx) {
    const mint = (ctx.mint ??= mintId(ctx))
    // as of the op it runs in: what that op's stamp has no field for keeps what is stored
    const send = async (name, verb, next) => {
      ctx.touched?.push(name)
      const value = spec.dispatch.encode(`@${ns}/${verb}-${verbOf(name)}`, next)
      return router.dispatch(await decode(value, ctx.stamp, ctx.view), { ...ctx, nested: true })
    }
    // held to the fields as a direct write is, before the encoder drops or chokes on one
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
      // an upsert, as the set operator appends it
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

  // a rule that errors must not diverge peers: a throw refuses exactly like a false verdict.
  // Resolves to whether one granted
  async function fire(fns, hctx, vote) {
    let granted = false
    for (const fn of fns) {
      let verdict
      try {
        verdict = await fn(hctx)
      } catch (err) {
        throw CeroError.REFUSED('hook', err.message)
      }
      must(!vote || verdict !== false, 'hook')
      if (verdict === 'grant') granted = true
    }
    return granted
  }

  // hooks run inside the op's transaction on every peer, so their verdict is part of the op.
  // Resolves to the row that landed, which a before hook may have changed. With a `rule`, a
  // member's removal or change of rank: her rank allows it, as `meta.ranked` says, or a rule on
  // members answers 'grant' (never a bare true, every rule's "no objection"), and a false refuses
  // either. Decided before anything moves, so a refusal leaves her as she was. An op that read
  // `who` writes, with nothing written since, hands it in
  async function hooked(fns, meta, ctx, write, { rule = null, who = null } = {}) {
    if (!fns) {
      must(!rule || meta.ranked, rule)
      await write(meta.row)
      return meta.row
    }
    const writer = who ?? (await author(ctx))
    const hctx = {
      id: null,
      row: null,
      existing: null,
      ...meta,
      ...writer,
      device: idOf(ctx),
      ts: ctx.ts ?? 0,
      ...operators(ctx)
    }
    const granted = await fire(fns.before, hctx, true)
    // a grant widens rank among the room's writers only: never for a reader, nor for someone who
    // is no member at all, whatever a rule wrote on ctx
    must(
      !rule || meta.ranked || (granted && Boolean(writer.memberId) && can(writer.role, C.WRITE)),
      rule
    )
    await write(hctx.row)
    // once every row of the op landed: a join's after hooks write as a member
    if (fns.after.length) {
      ;(ctx.later ??= []).push(async () => {
        Object.assign(hctx, await author(ctx))
        await fire(fns.after, hctx, false)
      })
    }
    return hctx.row
  }

  // a builtin row lands as a schema ref's does, through its ref's hooks. An op that read the row
  // under its id, or who writes it, with nothing written since, hands them in
  async function save(ctx, op, name, row, { stored, who } = {}) {
    const fns = pick(op, ctx)
    if (fns) stored ??= rowOf(ctx.view, col(name), row.id)
    const meta = { op, name, id: row.id, row, existing: fns ? await stored : null }
    // a before hook may write, or change the row: what it lands over is read again
    if (fns?.before.length) stored = undefined
    return hooked(fns, meta, ctx, (r) => insert(ctx.view, name, r, stored), { who })
  }

  // a seat taken again, as a linked device's own claim does, keeps the chain its link wrote. With
  // it go the device keys of the proof it was `verified` with, which a removal told later is read by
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

  // deleting a row that is not there changes nothing, and fires nothing
  async function drop(ctx, name, id) {
    const fns = pick('del', ctx)
    const existing = fns ? await rowOf(ctx.view, col(name), id) : null
    await hooked(existing ? fns : null, { op: 'del', name, id, existing }, ctx, () =>
      delRow(ctx.view, col(name), id)
    )
  }

  // a demoted member keeps its writer seat, so rows are gated by role; a writer with no
  // member row is not a member and writes nothing. Resolves to who she is
  const requireWrite = async (ctx) => {
    const who = await author(ctx)
    must(can(who.role, C.WRITE), 'write')
    return who
  }
  // own: the author may change their rows, anyone with REMOVE may moderate the rest
  const requireOwn = (who, existing) =>
    must(
      existing?.memberId == null || existing.memberId === who.memberId || can(who.role, C.REMOVE),
      'own'
    )

  // who writes, checked for WRITE while the row under the id, when `need`ed, reads alongside
  const load = async (ctx, name, id, single, need) => {
    const cpath = col(name)
    const stored = need ? (single ? ctx.view.findOne(cpath, {}) : rowOf(ctx.view, cpath, id)) : null
    const who = await together(requireWrite(ctx), stored)
    return { cpath, who, stored, existing: await stored }
  }

  const upsert = (name, kind, own) => async (op, ctx) => {
    const single = kind !== C.COLLECTION
    const fns = single ? pick('set', ctx) : null
    const { cpath, who, stored, existing } = await load(ctx, name, op.id, single, !single || fns)
    op.memberId = who.memberId
    if (single) {
      return hooked(
        fns,
        { op: 'set', name, row: op, existing },
        ctx,
        (row) => {
          checkFiles(name, row)
          return ctx.view.insert(cpath, row)
        },
        { who }
      )
    }
    // add on an existing id is an overwrite, same ownership rule as set
    if (own) requireOwn(who, existing)
    await save(ctx, 'put', name, op, { stored, who })
  }

  const update = (name, own) => async (op, ctx) => {
    const { who, existing } = await load(ctx, name, op.id, false, true)
    if (!existing) return
    if (own) requireOwn(who, existing)
    // memberId is attribution: derived here, never merged off the wire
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
      const fns = pick('del', ctx)
      const { cpath, who, existing } = await load(ctx, name, op.id, single, own || fns)
      if (own) requireOwn(who, existing)
      const meta = single ? { op: 'del', name, existing } : { op: 'del', name, id: op.id, existing }
      return hooked(fns, meta, ctx, () => ctx.view.delete(cpath, single ? {} : op), { who })
    }

  // an op's after hooks run once all its rows landed; its ctx writes count on its node's mint
  const add = (verb, fn) =>
    router.add(`@${ns}/${verb}`, async (op, ctx) => {
      if (AUTH_OPS.has(verb)) {
        ctx.auth = null
        ctx.onAuthDirty?.()
      }
      const prevLater = ctx.later
      ctx.later = null
      try {
        await fn(op, ctx)
        if (ctx.later) for (let i = 0; i < ctx.later.length; i++) await ctx.later[i]()
      } finally {
        ctx.later = prevLater
      }
    })

  // a chain, its identity first, stands unless it passes a removed device key. A key its identity
  // removed, told or taken out by a device of hers, is passed by a key after it that stands: in
  // the root one seated, in a room one she told stands; one another member removed, or whose
  // record says not who, cuts whatever she told. With `telling`, as it will once she tells those
  // lists too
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

  const reqStands = (view, row) => stands(view, [row.identity, ...chainOf(row)])

  async function sat(view, { identity, key: deviceKey }) {
    const devices = await memberDevices(view, keyId(identity))
    return devices.some((d) => d.key && b4a.equals(d.key, deviceKey))
  }

  // what an identity was promised, the first made first
  async function promised(view, identity) {
    return (await all(view, requests))
      .filter((row) => row.promised && b4a.equals(row.identity, identity))
      .sort((a, b) => a.index - b.index)
  }

  // a request goes: a promise among them was handed the keys, so a rotation is owed
  async function forget(ctx, row) {
    if (!row) return
    await drop(ctx, 'requests', row.id)
    if (row.promised) await owe(ctx.view)
  }

  // a join turned away is answered at its reply address, under its invite. A writer with a request
  // hears through that: one of the two per writer, or a denial could race its keys. A spent
  // invite keeps the answer to its newest join alone, and a live one the newest to each identity
  // it turns away as removed, so nobody holding one fills the log
  async function refuse(
    ctx,
    { id, reply, expires, invite, identity = null },
    reason,
    last = false
  ) {
    if (await rowOf(ctx.view, requests, id)) return
    if (last) {
      for (const row of await all(ctx.view, refusals)) {
        const same = identity ? row.identity && b4a.equals(row.identity, identity) : row.spent
        if (row.invite === invite && same) await delRow(ctx.view, refusals, row.id)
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

  // a promise goes with the member or device it stood on: one no device claimed hears why, so
  // its claim ends
  async function withdraw(ctx, row) {
    if (!row?.promised || (await sat(ctx.view, row))) return forget(ctx, row)
    await forget(ctx, row)
    await refuse(ctx, row, 'removed')
  }

  // the requests a test picks are withdrawn
  async function withdrawMatching(ctx, test) {
    for (const row of await all(ctx.view, requests)) {
      // waiting or promised: one admitted at its join has a seat of its own to lose
      if ((!row.admitted || row.promised) && (await test(row))) await withdraw(ctx, row)
    }
  }

  // a writer's seat goes, with its device row and its ask for the keys
  async function clearSeat(ctx, id) {
    await ctx.host.removeWriter(hid.decode(id))
    await drop(ctx, 'devices', id)
    await delRow(ctx.view, asks, id)
  }

  // a seated device goes, and a rotation is owed: it held the keys
  async function evictDevice(ctx, id, forgetReq = true) {
    await clearSeat(ctx, id)
    await owe(ctx.view)
    if (forgetReq) await forget(ctx, await rowOf(ctx.view, requests, id))
    else await drop(ctx, 'requests', id)
  }

  // its joins still waiting for a member are turned away with it, and the promises made under it
  // withdrawn, unless it was used up by the join it let in; admitted ones are still owed their
  // keys. Its id stays, and its secret, so a later join with it is opened and hears why
  async function spend(ctx, invite, reason) {
    await drop(ctx, 'invites', invite.id)
    await ctx.view.insert(spent, {
      id: invite.id,
      reason,
      expires: invite.expires || 0,
      secret: invite.secret,
      confirm: invite.confirm
    })
    // one made to a member went to her with the keys: unused, she holds them and no seat
    if (invite.to && reason !== 'spent') await owe(ctx.view)
    for (const req of await all(ctx.view, requests)) {
      if (req.invite !== invite.id) continue
      const kept =
        req.admitted &&
        (!req.promised ||
          reason === 'spent' ||
          // a removal withdraws what no device claimed: a promise kept waits for a member to settle it
          (reason === 'removed' && (req.accepted || (await sat(ctx.view, req)))))
      if (kept) continue
      await forget(ctx, req)
      await refuse(ctx, req, reason)
    }
  }

  // a removal by someone who may remove spends the invites that let in on their own: one the
  // removed held, or saw, brings nobody in after it. Those that wait for an accept stay. A promise
  // no device claimed goes too, its invite used up or not, unless a member accepted it
  async function shut(ctx) {
    for (const invite of await all(ctx.view, invites)) {
      if (invite.secret && !invite.confirm) await spend(ctx, invite, 'removed')
    }
    for (const row of await all(ctx.view, requests)) {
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

  // a device goes with its seat and its key: by its own member, or one who may remove her
  async function unseat(ctx, id, device) {
    const { memberId: by, role: r } = await author(ctx)
    if (device?.memberId !== by) {
      const tRole = device?.memberId ? (await getMember(ctx.view, device.memberId))?.role : null
      must(can(r, C.REMOVE) && (!tRole || outranks(r, tRole)), 'remove')
    }
    const may = can(r, C.REMOVE)
    // a removed device's key, and any device it attests after, stays out: its chain is static, so
    // the removal is kept here, beside the members', with whether it spent the open invites
    if (device?.key) await recordRemoval(ctx, keyId(device.key), by, { spent: may })
    // with the seat go the keys its writer was still owed, and what its device key was promised:
    // a rotation is sealed to the promised
    if (device) {
      await evictDevice(ctx, id)
      if (device.key) await withdrawMatching(ctx, (row) => has(chainOf(row), device.key))
      if (may) await shut(ctx)
    } else {
      await clearSeat(ctx, id)
      await withdraw(ctx, await rowOf(ctx.view, requests, id))
    }
  }

  // a device seats only itself: the row's device key is the one its own proof ends at, and a
  // rotation seals to it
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
    // a member stands on what this device was promised, or every device she links would take a
    // row on one promise; who is no member yet, on any made to her
    const mine = made.find((row) => b4a.equals(row.key, signed.device))
    must(genesis || can(known?.role, C.INVITE) || (known ? mine : made[0]), 'invite')
    // only a device of the signer's own identity: another member's device seats itself through
    // its join, or any key the signer holds would act as them
    must(
      (!op.memberId || op.memberId === memberId) &&
        !(await boundElsewhere(ctx.view, op.writer, memberId)),
      'member'
    )
    // a promise kept: the member it was made to, at the role of the first one made. One made to
    // a member is kept at the role she holds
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
    if (genesis || can(role, C.WRITE)) await seatWriter(ctx, op.writer)
    // a linked device's seat keeps the chain its promise carries. The promises stay: a member
    // who may invite settles one once it sees it kept
    await seat(ctx, op.writer, memberId, ts, signed.device, linkOf(mine?.proof), op.proof)
  })

  add('del-writer', async (op, ctx) => {
    if (!isKey(op.writer)) return
    const id = keyId(op.writer)
    await unseat(ctx, id, await getDevice(ctx.view, id))
  })

  // a device tells the room which device keys of its identity are removed and which stand. For
  // its identity alone: the removed add up, the standing replace those told before, and the seats
  // of the identity whose chain no longer stands go, with the joins that wait or were promised
  // through one. Told by someone who may remove, a key no removal that spent the open invites
  // covers is a removal by her
  add('revoke', async (op, ctx) => {
    // the chain of the device that tells: its seat's, or for a member's device with none here, a
    // reader's other one, or one whose row keeps no key, the chain of the proof its identity signs
    // over the core it tells from
    let chain = null
    if (ctx.key) {
      const device = await getDevice(ctx.view, idOf(ctx))
      if (device?.memberId && device.key) {
        chain = seatChain(device)
      } else {
        const c0 = Identity.chain(op.proof)
        if (
          Identity.verify(op.proof, admission(ctx.dbKey, ctx.key, ctx.key), c0[0]) &&
          (await getMember(ctx.view, keyId(c0[0])))
        ) {
          chain = c0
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
    // one with no row here is known by what it tells: itself among those that stand
    const own = chain[chain.length - 1]
    must(
      mine.some((d) => b4a.equals(d.key, own)) || has(keysOf(op.standing), own),
      'revoke',
      'a device tells itself standing'
    )
    // one telling is bounded, an identity's removals are not: a cap on those would let a device
    // fill it with made-up keys and keep its own in
    must(
      added.length <= MAX_REMOVED || ctx.host.genesis,
      'revoke',
      `at most ${MAX_REMOVED} new device keys removed per telling`
    )
    let uncovered = false
    for (const key of told?.spent ? added : removed) {
      if (!(await rowOf(ctx.view, removals, keyId(key)))?.spent) uncovered = true
    }
    const spends = uncovered && can(await roleOf(ctx), C.REMOVE)
    await ctx.view.insert(removals, {
      id,
      index: 0,
      by: memberId,
      removed: b4a.concat(removed),
      standing: b4a.concat(keysOf(op.standing)),
      spent: spends || !uncovered
    })
    // a removed device that never sat here may hold the key through its identity's root, unless
    // the room was made after the removal
    if (added.length && !ctx.host.genesis) await owe(ctx.view)
    for (const d of mine) if (!(await stands(ctx.view, seatChain(d)))) await evictDevice(ctx, d.id)
    await withdrawMatching(ctx, async (row) => !(await reqStands(ctx.view, row)))
    if (spends) await shut(ctx)
  })

  // the genesis batch names the creator; everyone after comes in through a signed join
  add('add-member', async (op, ctx) => {
    // an existing member keeps its row: its rank changes only through set-member
    if (!isKey(op.key) || (await getMember(ctx.view, op.id))) return
    // every member id is an identity key: rotation seals to it
    must(ctx.host.genesis && isIdentity(op.id), 'member')
    await save(ctx, 'put', 'members', op)
  })

  add('set-member', async (op, ctx) => {
    const existing = await getMember(ctx.view, op.id)
    if (!existing) return
    const { memberId, role: r } = await author(ctx)
    // whose row it is decides what may change: your own is writable, another member's only
    // for an authorised role change. Key and provenance never come off the wire
    const isSelf = op.id === memberId
    const ranks = Boolean(op.role) && op.role !== existing.role
    if (!isSelf && !ranks) return
    // a release before seatless writes takes every field of a reader's row: below it, none goes in
    must(
      !isSelf ||
        can(existing.role, C.WRITE) ||
        !((since?.routes[`@${ns}/ask-key`] ?? 0) > ctx.stamp),
      'route',
      'a reader writes her row in a room at a newer version'
    )
    // what a member who may not write sets on her own row, her name and avatar, as profileSync mirrors it
    const next = !isSelf
      ? { ...existing }
      : can(existing.role, C.WRITE)
        ? { ...op }
        : {
            ...existing,
            ...('name' in op && { name: op.name }),
            ...('avatar' in op && { avatar: op.avatar })
          }
    Object.assign(next, {
      key: existing.key,
      role: existing.role,
      createdAt: existing.createdAt,
      updatedAt: op.updatedAt || existing.updatedAt
    })

    let ranked = false
    if (ranks) {
      // a rank cero has no name for is no rank, granted or not
      if (!isRank(op.role)) throw CeroError.INVALID(`'${op.role}' is not a role`)
      // the last owner keeps her rank, whatever a rule grants, as she is never removed
      if (existing.role === C.OWNER && (await orphans(ctx.view, op.id))) {
        throw CeroError.INVALID(
          'the last owner cannot be demoted: make another member an owner first'
        )
      }
      next.role = op.role
      ranked = can(r, C.ASSIGN) && grants(r, op.role) && outranks(r, existing.role)
    }
    const row = ranks
      ? await hooked(
          pick('set', ctx),
          { op: 'set', name: 'members', id: op.id, row: next, existing, ranked },
          ctx,
          (member) => insert(ctx.view, 'members', member),
          { rule: 'assign' }
        )
      : await save(ctx, 'set', 'members', next)
    // WRITE decides the writer seats: a demotion takes them, a promotion gives them back.
    // Device rows stay: an unresolvable writer would read as not yet enrolled and pass the gate
    const writes = can(row.role, C.WRITE)
    if (can(existing.role, C.WRITE) === writes) return
    const seats = (await memberDevices(ctx.view, row.id)).map((d) => hid.decode(d.id))
    // only enrolled devices come back: a revoked writer has no device row
    if (writes) for (const key of seats) await seatWriter(ctx, key)
    else for (const key of row.key ? [row.key, ...seats] : seats) await ctx.host.removeWriter(key)
  })

  add('del-member', async (op, ctx) => {
    const existing = await getMember(ctx.view, op.id)
    if (!existing) {
      // taken out after she left: leaving first dodges nothing
      if ((await rowOf(ctx.view, removals, leftId(op.id))) && can(await roleOf(ctx), C.REMOVE)) {
        await shut(ctx)
      }
      return
    }
    // leaving is hers: only someone else taking her out turns her older codes away
    const { memberId: by, role: r } = await author(ctx)
    const leaving = op.id === by
    // the last owner stays, whatever a rule grants: without her nobody outranks the rest
    if (existing.role === C.OWNER && (await orphans(ctx.view, op.id))) {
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
        ...(leaving ? {} : { ranked: can(r, C.REMOVE) && outranks(r, existing.role) })
      },
      ctx,
      // every device of the member goes with them, and any keys they were still owed
      async () => {
        if (existing.key) await ctx.host.removeWriter(existing.key)
        for (const d of await memberDevices(ctx.view, op.id)) await evictDevice(ctx, d.id, false)
        for (const row of await promised(ctx.view, hid.decode(op.id))) await withdraw(ctx, row)
        await delRow(ctx.view, membersCol, op.id)
      },
      leaving ? undefined : { rule: 'remove' }
    )
    // an invite they could hold, or saw, does not bring them back on its own: after a removal it is turned away, after
    // leaving it waits for a member to accept her again, so leaving first never dodges a removal
    await recordRemoval(ctx, leaving ? leftId(op.id) : op.id, by)
    if (!leaving) await shut(ctx)
  })

  add('rotate-key', async (op, ctx) => {
    let decoded = null
    // envelopes that do not decode would stop every later audit
    if (op.wrapped?.byteLength) {
      try {
        decoded = c.decode(wraps, op.wrapped)
      } catch {
        // left null: the op is dropped below
      }
    }
    if (
      !decoded ||
      // the commitment lets every member verify the sealed secret, so a rotator cannot split the database
      op.commit?.byteLength !== 32 ||
      // the stamp is picked before any block is written, so epochs reorder freely; uniqueness is enforced here
      !Number.isInteger(op.stamp) ||
      op.stamp <= 0 ||
      op.stamp > 0xffffffff
    ) {
      return
    }
    const role = await roleOf(ctx)
    const aside = !can(role, C.REMOVE)
    // a reorder can take her rank after she wrote under her key: kept, what she wrote reads
    must(
      !aside || (can(role, C.WRITE) && (await hasSince(ctx.view, 'epoch', 'aside'))),
      'rotate',
      'rotate requires the remove permission'
    )
    const taken = (await all(ctx.view, epochsCol)).find((r) => r.stamp === op.stamp)
    // one key per stamp: a counted rotation always lands, and takes it from one set aside
    if (taken && (aside || !taken.aside)) return
    if (taken) await ctx.view.delete(epochsCol, { epoch: taken.epoch })
    // sequence numbers order epochs; concurrent rotations get consecutive sequences, both readable
    const row = {
      epoch: await bump(ctx.view, C.EPOCHS),
      stamp: op.stamp,
      wrapped: op.wrapped,
      createdAt: op.createdAt || 0,
      commit: op.commit,
      aside
    }
    await ctx.view.insert(epochsCol, row)
    // sealed before a removal it crossed, it names a device taken out since: one more is owed.
    // Whether a rotation names a device with no seat and no promise where it lands. A promise row
    // is one that stands: a removal takes those on its key, and past its invite a member withdraws it.
    // The keys an open seat names are promised too, until their member comes: a key sealed to them
    // owes no other
    if (!aside) {
      let seats = null
      let out = false
      for (const { id } of decoded) {
        if ((await getDevice(ctx.view, id)) || (await rowOf(ctx.view, requests, id))?.promised) {
          continue
        }
        // the device keys the invites that stand name: only a seat names any
        if (!seats) {
          seats = new Set()
          for (const { keys } of await all(ctx.view, invites)) {
            for (const key of keysOf(keys)) seats.add(keyId(key))
          }
        }
        if (!seats.has(id)) {
          out = true
          break
        }
      }
      await owe(ctx.view, out ? 1 : 0)
    }
    ctx.touched?.push(C.EPOCHS)
    // learned once its batch commits: a refused batch teaches no epoch, and a dry run commits nothing
    ctx.epochs?.push(row)
  })

  // an owner or an admin moves the version, so a room never waits on one person's device, and only
  // up: a lower one is no change and no error. The genesis batch raises first, before the member
  // row it writes, so all of it runs at the version
  add('upgrade', async (op, ctx) => {
    must(ctx.host.genesis || C.RANK[await roleOf(ctx)] >= C.RANK[C.ADMIN], 'upgrade')
    if (op.version > (await versionOf(ctx.view))) {
      await ctx.view.insert(countersCol, { name: C.VERSION, value: op.version })
    }
  })

  add('del-device', async (op, ctx) => {
    const device = await getDevice(ctx.view, op.id)
    if (device) await unseat(ctx, op.id, device)
  })

  // a device row is the writer→role mapping, so memberId never comes off the wire; a core no
  // member owns writes none, or any stranger's optimistic node would plant a device in the database
  const bind = async (ctx) => {
    const { memberId } = await author(ctx)
    must(memberId, 'member')
    return memberId
  }
  // a device describes only itself: another's record, or a made-up id, would break removing it
  const selfOnly = (op, ctx) => must(ctx.key && op.id === idOf(ctx), 'device')

  // a device's own row, under its member, keeping the key and chain `existing` has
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
  // the device key and the chain stay what the admission proved, never what the row says
  add('add-device', async (op, ctx) =>
    saveSelfDevice('put', op, ctx, await getDevice(ctx.view, op.id))
  )
  // another device of its member renames it while it stands, and changes nothing else of the row
  add('set-device', async (op, ctx) => {
    const existing = await getDevice(ctx.view, op.id)
    const ts = op.updatedAt || 0
    const wid = idOf(ctx)
    if (wid && existing && op.id !== wid) {
      const by = await getDevice(ctx.view, wid)
      must(by?.memberId && by.memberId === existing.memberId, 'device')
      must(!existing.key || (await stands(ctx.view, seatChain(existing))), 'removed')
      return save(ctx, 'set', 'devices', { ...existing, name: op.name, updatedAt: ts })
    }
    await saveSelfDevice('set', op, ctx, existing, {
      createdAt: existing?.createdAt || op.createdAt || ts,
      updatedAt: ts
    })
  })

  // a device of a member who stands asks for the keys it lacks, from its own core whether it
  // writes or only reads: one row, at the address it asked with last, that only its own op closes
  add('ask-key', async (op, ctx) => {
    selfOnly(op, ctx)
    if (!isKey(op.reply)) return
    await bind(ctx)
    ctx.touched?.push(C.ASKS)
    await ctx.view.insert(asks, { id: op.id, reply: op.reply })
  })
  add('del-owed', async (op, ctx) => {
    selfOnly(op, ctx)
    ctx.touched?.push(C.ASKS)
    await ctx.view.delete(asks, op)
  })

  // a pass waits in a room both are in for the member it is sealed to: left by a member who
  // writes, under her name, never over another, and taken out by either of them or by one who may
  // remove
  add('add-pass', async (op, ctx) => {
    const stored = rowOf(ctx.view, passes, op.id)
    const who = await together(requireWrite(ctx), stored)
    must(op.pass.byteLength <= C.MAX_PASS && !(await stored), 'pass')
    ctx.touched?.push(C.PASSES)
    await ctx.view.insert(passes, { ...op, by: who.memberId })
  })
  add('del-pass', async (op, ctx) => {
    const row = await rowOf(ctx.view, passes, op.id)
    if (!row) return
    const { memberId, role } = await author(ctx)
    must(memberId && (memberId === row.to || memberId === row.by || can(role, C.REMOVE)), 'pass')
    ctx.touched?.push(C.PASSES)
    await delRow(ctx.view, passes, op.id)
  })

  // a rotation is sealed to the keys an invite names: only a seat names any, the kind a removal spends first
  const named = ({ keys, to, secret, confirm, reuse }) =>
    !keys?.byteLength || (to && secret && !confirm && !reuse && keys.byteLength <= C.MAX_PASS)

  add('add-invite', async (op, ctx) => {
    const stored = rowOf(ctx.view, invites, op.id)
    const who = await together(requireWrite(ctx), stored)
    // an invite grants at most its minter's rank, or the join it admits would grant more
    must(!(await stored) && grants(who.role, op.role) && named(op), 'invite')
    await save(ctx, 'put', 'invites', op, { stored, who })
  })
  add('set-invite', async (op, ctx) => {
    const r = await roleOf(ctx)
    const existing = await rowOf(ctx.view, invites, op.id)
    if (!existing) return
    const next = { ...existing, ...op }
    must(can(r, C.REMOVE) && grants(r, next.role) && named(next), 'invite')
    await save(ctx, 'set', 'invites', next)
  })
  // a live invite is revoked; a spent one, deleted again once it ran out, is forgotten. Before, a
  // second revoke, which two devices write as readily as one, keeps it: whoever holds it hears why
  add('del-invite', async (op, ctx) => {
    const r = await roleOf(ctx)
    const existing = await rowOf(ctx.view, invites, op.id)
    if (existing) {
      must(can(r, C.REMOVE) && grants(r, existing.role), 'invite')
      return spend(ctx, existing, 'revoked')
    }
    const record = await rowOf(ctx.view, spent, op.id)
    if (!record) return
    must(can(r, C.REMOVE), 'invite')
    if (record.expires && record.expires <= (ctx.ts || 0)) await delRow(ctx.view, spent, op.id)
  })

  // the request a join writes under its writer's id
  const reqRow = (invite, identity, deviceKey, writer, reply, ts) => ({
    id: keyId(writer),
    identity,
    key: deviceKey,
    invite: invite.id,
    role: invite.role,
    reply,
    expires: invite.expires || 0,
    createdAt: ts
  })

  // the member, when new, and its device, seated when the member writes; its request stays until
  // a member delivered the keys. The invite is spent unless it is reusable. With `link`, a device
  // of a member, linked by one of its devices: no member row, a seat under theirs with the chain
  // the linking device wrote
  async function admit(
    ctx,
    { invite, identity, memberId, key: deviceKey, writer, reply, role, ts, proof, link = false }
  ) {
    memberId ??= keyId(identity)
    identity ??= hid.decode(memberId)
    must(!(await boundElsewhere(ctx.view, writer, memberId)), 'member')
    const member =
      (await getMember(ctx.view, memberId)) ??
      (link || invite.secret
        ? null
        : await save(ctx, 'put', 'members', {
            id: memberId,
            key: writer,
            role,
            createdAt: ts,
            updatedAt: ts
          }))
    let extra = null
    // let in through an invite with an address of its own: admitted, with no member and no seat
    // until a device of the identity, holding the keys, seats itself. With a link's chain for its
    // proof, that one device
    if (invite.secret) {
      // only an accept hands a promise an invite that waits
      const accepted = !!invite.confirm && (await hasSince(ctx.view, 'request', 'accepted'))
      extra = { promised: true, proof, ...(accepted && { accepted }) }
    } else {
      if (can(member.role, C.WRITE)) await seatWriter(ctx, writer)
      await seat(ctx, writer, memberId, ts, deviceKey, link ? proof : null, proof)
    }
    await save(ctx, 'put', 'requests', {
      ...reqRow(invite, identity, deviceKey, writer, reply, ts),
      role: link ? member.role : role,
      admitted: true,
      ...extra
    })
    if (!invite.reuse) await spend(ctx, invite, 'spent')
  }

  // a join turned away under the invite it named
  const turnAway = (ctx, id, join, inv, reason, last, identity = null) =>
    refuse(
      ctx,
      { id, reply: join.reply, expires: inv.expires || 0, invite: inv.id, identity },
      reason,
      last
    )

  // the joiner's own core asks in: the invite proves it may, its device signs where the keys go
  // and the proof's chain says whose device it is
  add('join', async (op, ctx) => {
    // null when it does not open: anyone may append a join. One that names its invite is sealed to
    // that invite's own address, and only its row, live or spent, has the secret; the name in the
    // clear is the one in the box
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
        const dec = plain && c.decode(Join, plain)
        if (dec && (!op.invite || b4a.equals(dec.invite, op.invite))) join = dec
      } catch {
        // a box that does not open or decode carries no join
      }
    }
    if (!join || !ctx.key || !Invite.proven(join.invite, ctx.key, join.signature)) return
    const signed = Identity.verify(join.proof, joining(ctx.dbKey, join.invite, ctx.key, join.reply))
    if (!signed) return
    const id = idOf(ctx)
    const invId = b4a.toHex(join.invite)
    const invite = await rowOf(ctx.view, invites, invId)
    const record = invite ?? (await rowOf(ctx.view, spent, invId))
    // an invite with an address of its own is joined by name only
    if (record?.secret && !op.invite) return
    if (!invite) {
      // an invite the database never held could be anyone's: nobody answers it. One it held
      // answers from the version that has an invite's secret, whatever stamp a join carries
      return record
        ? turnAway(
            ctx,
            id,
            join,
            record,
            record.reason,
            await hasSince(ctx.view, 'invite', 'secret')
          )
        : undefined
    }
    const ts = join.ts || 0
    const memberId = keyId(signed.identity)
    const known = await getMember(ctx.view, memberId)
    const removal = known ? null : await rowOf(ctx.view, removals, memberId)
    if (
      (removal && (invite.index ?? 0) <= removal.index) ||
      !(await stands(ctx.view, Identity.chain(join.proof)))
    ) {
      // from the version whose refusals record who joined
      const last = await hasSince(ctx.view, 'refusal', 'identity')
      return turnAway(ctx, id, join, invite, 'removed', last, last ? signed.identity : null)
    }
    // one made to a member lets in her devices alone
    if (invite.to && invite.to !== memberId) {
      return turnAway(ctx, id, join, invite, 'denied', true, signed.identity)
    }
    await delRow(ctx.view, refusals, id)
    const gone = known ? null : await rowOf(ctx.view, removals, leftId(memberId))
    if ((invite.confirm || (gone && (invite.index ?? 0) <= gone.index)) && !known) {
      // a promise it writes over was handed the keys
      if ((await rowOf(ctx.view, requests, id))?.promised) await owe(ctx.view)
      return save(ctx, 'put', 'requests', {
        ...reqRow(invite, signed.identity, signed.device, ctx.key, join.reply, ts),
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

  // a waiting join, admitted at a role within the invite's and the accepter's; with a proof, as a
  // device of the accepter's own identity, which its device attested
  add('accept', async (op, ctx) => {
    const waiting = await rowOf(ctx.view, requests, op.id)
    if (!waiting || waiting.admitted) return
    const live = await rowOf(ctx.view, invites, waiting.invite)
    // spent by this, it says a member let the join in, whatever it asked for itself, from the
    // version whose requests say a member accepted them
    const invite =
      live && (await hasSince(ctx.view, 'request', 'accepted')) ? { ...live, confirm: true } : live
    const { memberId, role: r } = await author(ctx)
    const role = op.role || invite?.role
    must(invite && can(r, C.INVITE) && grants(r, role) && grants(invite.role, role), 'invite')
    const { identity, key: deviceKey, reply, proof, createdAt: ts = 0 } = waiting
    // a key removed since the join was made lets nobody in
    must(await reqStands(ctx.view, waiting), 'removed')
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

  // a waiting join is turned away by one who may invite; a promise is withdrawn by one who may
  // remove, since its joiner may hold the keys. Answered through the log like every refusal
  add('deny', async (op, ctx) => {
    const row = await rowOf(ctx.view, requests, op.id)
    if (!row || (row.admitted && !row.promised)) return
    const [perm, rule] = row.promised ? [C.REMOVE, 'remove'] : [C.INVITE, 'invite']
    must(can(await roleOf(ctx), perm), rule)
    // a promise its device claimed is settled: nobody is turned away and no keys are owed
    if (row.promised && (await sat(ctx.view, row))) return drop(ctx, 'requests', row.id)
    await forget(ctx, row)
    await refuse(ctx, row, op.reason || '')
  })

  // the joiner's own core takes back its join while it waits: an accept that landed first stands
  add('cancel-join', async (op, ctx) => {
    selfOnly(op, ctx)
    const row = await rowOf(ctx.view, requests, op.id)
    if (row && !row.admitted) await drop(ctx, 'requests', row.id)
  })

  // only a join writes a request
  const joinsOnly = () => must(false, 'request')
  add('add-request', joinsOnly)
  add('set-request', joinsOnly)

  // a denial, or keys delivered. A promise dropped before the device it was made to sat under its
  // member is one withdrawn: its joiner may hold the keys, so it takes the right to remove, unless
  // a key of its chain was removed since
  add('del-request', async (op, ctx) => {
    const r = await roleOf(ctx)
    must(can(r, C.INVITE), 'invite')
    const row = await rowOf(ctx.view, requests, op.id)
    if (!row) return
    const open = row.promised && !(await sat(ctx.view, row))
    must(!open || can(r, C.REMOVE) || !(await reqStands(ctx.view, row)), 'remove')
    await drop(ctx, 'requests', op.id)
    if (open) await owe(ctx.view)
  })

  // read by the joiner, or past its expiry with nobody waiting
  add('del-refusal', async (op, ctx) => {
    must(can(await roleOf(ctx), C.INVITE), 'invite')
    await delRow(ctx.view, refusals, op.id)
  })

  const putFile = upsert('files', C.COLLECTION, true)
  add('add-file', (op, ctx) =>
    putFile({ id: op.id, name: op.name ?? null, stamp: op.stamp ?? 0, from: op.from ?? null }, ctx)
  )
  add('set-file', update('files', true))
  add('del-file', remove('files', true))

  // held to its states on every peer, so a device with an older picture writes over no newer one
  const heldHandle = (write) => async (op, ctx) => {
    const was = await rowOf(ctx.view, col('handles'), op.id)
    // a write naming no state keeps the row's, `in` on a new row: its device may read an older one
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
  add('add-handle', heldHandle(upsert('handles', C.COLLECTION, false)))
  add('set-handle', heldHandle(update('handles', false)))
  add('del-handle', async (op, ctx) => {
    must(!UNSETTLED.has((await rowOf(ctx.view, col('handles'), op.id))?.state), 'state')
    return remove('handles', false)(op, ctx)
  })

  for (const [name, info] of Object.entries(refs)) {
    if (info.internal || info.kind === 'handle') continue
    if (info.kind === C.ACTION) {
      // an action does what its after hooks do; one with none here diverges this peer from those
      // that ran them, so it surfaces
      add(name, async (op, ctx) => {
        const fns = pick(name, ctx)
        if (!fns?.after.length) return onerror(CeroError.UNKNOWN('action hook', name))
        // an action is a write: a core no member owns, or a reader's optimistic op, runs none
        const who = await requireWrite(ctx)
        await hooked(fns, { op: name, name, row: op }, ctx, () => {}, { who })
      })
    } else if (info.kind === C.SINGLE) {
      add(`set-${name}`, upsert(name, C.SINGLE, false))
      // wipe the keyless single row (the dummy id in the op is ignored)
      add(`del-${name}`, remove(name, false, true))
    } else {
      add(`set-${name}`, update(name, info.own))
      add(`add-${name}`, upsert(name, C.COLLECTION, info.own))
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
      // a batch is one writer's contiguous run, so a refusal discards only that writer's ops
      const tx = view.transaction()
      // host calls survive a discarded transaction, so they replay once the batch commits
      const calls = []
      const deferred = Object.create(host)
      deferred.addWriter = (...args) => void calls.push(['addWriter', args])
      deferred.removeWriter = (...args) => void calls.push(['removeWriter', args])
      const epochs = []
      // refs hooks wrote, marked once their batch commits: a discarded batch, or a dry run, wakes nobody
      const touched = []
      const landed = []
      const decodedOps = []
      let refusal = null
      let version = cached ? lastVersion : null
      let prevKey = null
      let prevWid = null
      const onAuthDirty = () => {
        authDirty = true
        roleCache.clear()
      }

      for (const node of nodes) {
        // the version as it stands at this node, an upgrade earlier in the batch included
        version ??= await versionOf(tx)
        const stamp = Math.min(node.version, version)
        // replayed once this build reaches it
        if (stamp > contract()) {
          onskip(stamp)
          continue
        }
        try {
          const op = await decode(node.value, stamp, tx)
          // the one op that moves it, landed or not: the next node reads it again
          if (op.name === upgrade) version = null
          if (!prevKey || !b4a.equals(prevKey, node.key)) {
            prevKey = node.key
            prevWid = node.key ? keyId(node.key) : null
          }
          // never a clock: the node's time is the same on every peer
          await router.dispatch(op, {
            view: tx,
            host: deferred,
            key: node.key,
            writerId: prevWid,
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
          // only REFUSED aborts a batch: every peer derives it. Anything else skips one node, so an
          // older peer never drops a batch its newer neighbour applies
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
      // a view another build applied keeps its row until this device applies the log again; what
      // it skipped follows this device, since a reorder takes it back in the view alone
      const own = build()
      const ours = !before || (before[0] === own[0] && before[1] === own[1] && before[2] === own[2])
      for (let i = 0; ours && i < C.BUILT.length; i++) {
        if (before?.[i] !== own[i]) {
          await tx.insert(countersCol, { name: C.BUILT[i], value: own[i] })
        }
      }
      version ??= await versionOf(tx)
      await tx.flush()
      if (changed) for (const name of touched) touch(name)
      // before apply() returns: autobee clears host.applying right after, and addWriter reads it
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
        const wid = prevKey && b4a.equals(prevKey, last.key) ? prevWid : null
        const info = wid ? roleCache.get(wid) : null
        if (info && C.RANK[info.role] >= C.RANK[C.ADMIN]) {
          vouched = { key: last.key, length: last.length }
        }
      }
      return { landed, ops: decodedOps, changed, vouched, version }
    }
  }
}
