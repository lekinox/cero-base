import { Readable } from 'streamx'

import { encodeId, decodeId, checkType } from '@cero-base/core/blobs/codec'
import { onAbort, subscribe, isOptions } from '@cero-base/core/utils'
import { CeroError } from '@cero-base/core/errors'

import { LANES } from './line.js'
import { resolvedFrom, changedPart } from './resolved.js'

/**
 * @typedef {import('./refs.js').Ref} Ref
 * @typedef {import('../extensions/calls.js').Line} Line
 * @typedef {import('@cero-base/core/database').HookContext} HookContext
 * @typedef {import('../handle/index.js').Context | import('../rpc/client.js').Context} Context
 * @typedef {import('@cero-base/core/database').Row} Row
 * @typedef {import('@cero-base/core/database').SingleResult} SingleResult
 * @typedef {import('@cero-base/core/database').ListResult} ListResult
 */

/**
 * Resolve a durable file id (+ optional name) to the read shape returned
 * everywhere: `{ id, name?, type, size, url }`.
 *
 * @param {Context} handle
 * @param {string} id
 * @param {string} [name]
 * @returns {{ id: string, type: string, size: number, url: string, name?: string }}
 */
function resolveFile(handle, id, name) {
  const { type, blobId } = decodeId(id)
  const file = { id, type, size: blobId.byteLength, url: handle._link(id) }
  if (name != null) file.name = name
  return file
}

/**
 * Insert (or overwrite by id) a row on `ref`.
 *
 * @param {Ref} ref
 * @param {Row} row
 * @returns {Promise<SingleResult>}
 */
export async function put(ref, row) {
  // an extension's setup runs while the root opens, so a call there waits for the open; on an open
  // handle nothing is awaited, so the call reaches the database in the caller's run, where a hook's
  // guard sees it
  if (ref.handle.opened === false) await ref.handle.ready()
  return ref.name === 'files' ? putFile(ref, row) : ref.handle.store.put(ref.name, row)
}

async function putFile(ref, row) {
  const handle = ref.handle
  if (handle.rpc) return handle.put('files', row)
  const { data, type, name = null, from = null } = row
  checkType(type)
  const blobs = handle.blobs // captured once — the instance carries its epoch stamp
  await blobs.ready()
  const blobId = await blobs.put(data)
  const id = encodeId(blobs.key, blobId, type)
  await handle.store.call('add-file', { id, name, stamp: blobs.stamp || 0, from })
  return { data: resolveFile(handle, id, name) }
}

/**
 * Upsert a row on `ref` — merges with the existing row and preserves `createdAt`.
 *
 * @param {Ref} ref
 * @param {Row} row
 * @param {{ upsert?: boolean }} [opts]
 * @returns {Promise<SingleResult | null>}
 */
export async function set(ref, row, opts) {
  if (ref.handle.opened === false) await ref.handle.ready()
  return ref.handle.store.set(ref.name, row, opts)
}

/**
 * Delete a row by id (collection refs), or wipe the row (single refs).
 *
 * @param {Ref} ref
 * @param {string} [id]
 * @returns {Promise<void>}
 */
export async function del(ref, id) {
  if (ref.handle.opened === false) await ref.handle.ready()
  if (ref.kind === 'handle') {
    const store = parentStore(ref)
    const { data: row } = await store.get('handles', id)
    // a room still in use keeps its key there: `cero.leave` ends it
    if (row && !ENDED.has(row.state || 'in')) throw CeroError.REFUSED('state')
    return store.del('handles', id)
  }
  await ref.handle.store.del(ref.name, id)
  // a device removed is cut from every room open here, with its new key, before this resolves
  if (ref.name === 'devices' && ref.handle.children) await ref.handle._pruneAll()
}

/**
 * Invoke an `action`-kind ref (a custom mutation declared in the schema).
 *
 * @param {Ref} ref
 * @param {Row} [d]
 * @returns {Promise<void>}
 */
export async function call(ref, d) {
  if (ref.handle.opened === false) await ref.handle.ready()
  return ref.handle.store.call(ref.name, d)
}

const WRITES = { single: ['set', 'del'], collection: ['put', 'set', 'del'] }
const ENDED = new Set(['left', 'removed', 'denied', 'expired', 'cancelled'])

/**
 * Rule that runs before a write to `ref` lands, or before an action does: at apply, on every
 * peer, inside the op's transaction. Return `false` to refuse it: the writer's own call rejects
 * with `REFUSED`. `ctx` is
 * `{ op, name, row, existing, id, memberId, role, device, ts, get, put, set, del }`; mutate
 * `ctx.row` to rewrite what is stored. `op` is the op as it applies, so an upsert on a
 * collection is a `put`. The four operators on `ctx` read and write the handle as it stands at this
 * op, inside the transaction. Must be deterministic: read only `ctx`, never a clock or local
 * state. On a type ref (`me.room.notes`) it reaches every handle of the type before the handle
 * opens; register in an extension's `setup` to see every op the root applies too. The imported
 * operators throw inside a hook; use the ones on `ctx`. Not available over RPC.
 *
 * On `members`, removing someone or changing her rank is the rank's call by default: the writer
 * outranks whom she acts on, and `ctx.ranked` says whether she does. A rule there may return
 * `'grant'` to allow what rank alone refuses (a bare `true` grants nothing), or `false` to refuse
 * what it allows, and only a writer's grant counts. It is decided before anything moves. The
 * last owner is never removed nor demoted.
 *
 * @param {Ref} ref
 * @param {(ctx: HookContext) => unknown} fn
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {() => void}
 */
export function before(ref, fn, opts) {
  return hook('before', ref, fn, opts)
}

/**
 * Rule that runs after a write to `ref` lands, at apply, on every peer, inside the op's
 * transaction. On an action it is what the action does. Write derived rows through `ctx.put` /
 * `ctx.set` / `ctx.del`; a throw refuses the whole op. Same `ctx`, determinism and reach as
 * `before`. Use `watch(ref)` instead to observe writes locally.
 *
 * @param {Ref} ref
 * @param {(ctx: HookContext) => unknown} fn
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {() => void}
 */
export function after(ref, fn, opts) {
  return hook('after', ref, fn, opts)
}

// a write hook runs on each write op and keeps to its ref; an action is an op of its own
function hook(phase, ref, fn, opts) {
  if (ref.type) {
    return ref.handle._hookType(ref, (room) => hook(phase, room[ref.name], fn), opts)
  }
  const db = ref.handle.store
  const offs =
    ref.kind === 'action'
      ? [db[phase](ref.name, fn)]
      : (WRITES[ref.kind] || ['set']).map((op) =>
          db[phase](op, (ctx) => (ctx.name === ref.name ? fn(ctx) : undefined))
        )
  let stopAbort
  const off = () => {
    offs.forEach((unsub) => unsub())
    stopAbort?.()
  }
  stopAbort = onAbort(opts?.signal, off)
  return off
}

// handle refs read their rows from the parent's `handles` collection, filtered by type
const parentStore = (ref) => (ref.handle.root ? ref.handle.root.store : ref.handle.store)

// a list asks the store for the type, so limit and total count only it; an id is checked after
const ofType = (ref, q) => (typeof q === 'string' ? q : { ...q, type: ref.name })
const typed = (row, name) => ({ data: row?.type === name ? row : null })

// a list of handles is the ones the identity is in, unless it names a state
const standing = (q) => (typeof q === 'string' || q?.state ? q : { ...q, state: 'in' })

// whether a ref's rows name files to resolve here: across RPC the client has resolved them as it read
function resolves(ref) {
  if (ref.handle.rpc) return false
  return ref.name === 'files' || !!ref.handle.store.refs?.[ref.name]?.files?.length
}

function resolveResult(ref, res) {
  if (res == null || res.data == null || !resolves(ref)) return res
  const data = Array.isArray(res.data)
    ? resolvedFrom(
        res.data.map((row) => resolveRow(ref, row)),
        res.data
      )
    : resolveRow(ref, res.data)
  return { ...res, data }
}

// `unserved` takes the row when a file it names has no key yet
function resolveRow(ref, row, unserved) {
  if (!row || typeof row !== 'object') return row
  const handle = ref.handle
  const resolve = (id, name, stamp) => {
    if (!handle._registerBlobCore(id, stamp)) unserved?.add(row)
    return resolveFile(handle, id, name)
  }
  if (ref.name === 'files') {
    return { ...row, ...resolve(row.id, row.name, row.stamp) }
  }
  // a row that names no file is handed on as it is: only one with a file to resolve is copied
  let out = null
  for (const f of handle.store.refs[ref.name].files) {
    const v = row[f]
    if (v == null) continue
    out ??= { ...row }
    out[f] = resolve(v)
  }
  return out ?? row
}

// A watched list resolves the rows that changed since its last snapshot and keeps the others as it resolved
// them. A file with no key yet is tried again at every snapshot, and every file once a closing handle took keys.
function resolving(ref) {
  if (!resolves(ref)) return (res) => res
  const root = ref.handle.root
  const unserved = new Set()
  let held = []
  let out = []
  let pruned = root._pruned
  return (res) => {
    if (res == null || !Array.isArray(res.data)) return resolveResult(ref, res)
    if (pruned !== root._pruned) {
      pruned = root._pruned
      unserved.clear()
      held = []
      out = []
    }
    const part = changedPart(held, res.data)
    for (let i = part.start; i < part.start + part.drop; i++) unserved.delete(held[i])
    const again = [...unserved]
    unserved.clear()
    for (const row of again) resolveRow(ref, row, unserved)
    const fresh = part.rows.map((row) => resolveRow(ref, row, unserved))
    out = out.slice(0, part.start).concat(fresh, out.slice(part.start + part.drop))
    held = res.data
    return { ...res, data: resolvedFrom(out.slice(), held) }
  }
}

/**
 * Read from `ref`. For data refs, dispatches to the underlying store.
 *
 * @param {Ref} ref
 * @param {string | Record<string, unknown>} [q]
 * @returns {Promise<SingleResult | ListResult>}
 */
export async function get(ref, q) {
  if (ref.handle.opened === false) await ref.handle.ready()
  const live = ref.handle._live?.[ref.name]
  if (live) return live.get(q)
  if (ref.kind === 'handle') {
    const res = await parentStore(ref).get('handles', ofType(ref, standing(q)))
    return typeof q === 'string' ? typed(res.data, ref.name) : res
  }
  if (ref.name === 'handles') q = standing(q)
  return resolveResult(ref, await ref.handle.store.get(ref.name, q))
}

/**
 * Whether a handle has turned on a collection, a single or an action, or a field of one with
 * `field`. What a release holds back with `t.later` turns on once the handle's `status.version`
 * reaches the release that brought it; until then a write naming it fails with `UNSUPPORTED`.
 *
 * @param {Ref} ref  A ref of the root or of an open handle (`room.notes`).
 * @param {string} [field]
 * @returns {Promise<boolean>}
 */
export async function supports(ref, field) {
  const status = !ref.type && ref.handle.status
  if (!status) throw CeroError.INVALID('supports takes the ref of the root or of an open handle')
  const { meta } = ref.handle.spec
  const info = meta.refs[ref.name]
  const fields = meta.since?.types[info.schema] ?? {}
  if (field !== undefined && !(field in fields)) {
    throw CeroError.UNKNOWN('field', `${ref.name}.${field}`)
  }
  const { data } = await get(status)
  return Math.max(info.since ?? 0, fields[field] ?? 0) <= data.version
}

// a watch stream dies with its handle, or with the signal
const bindStream = (owner, stream, opts) => {
  const stopAbort = onAbort(opts?.signal, () => stream.destroy())
  // drop the abort listener once the stream ends
  if (stopAbort) stream.once('close', stopAbort)
  return owner.own ? owner.own(stream) : stream
}

/**
 * Read a ref as it changes. Each item is what `get(ref, query)` returns now; a slow reader gets
 * only the newest. With `changes: true` in the query each item also carries `changes`, the
 * `{ prev, next }` rows that changed since the item before, so a slow reader gets fewer items,
 * never fewer changes, and `reset`, set on the first item, whose changes list every row with
 * `prev: null`.
 *
 * @param {Ref} ref
 * @param {string | Record<string, unknown> & { changes?: boolean }} [query]
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {import('streamx').Readable}
 */
export function watch(ref, query, opts) {
  const id = typeof query === 'string'
  const { changes, ...rest } = (!id && query) || {}
  const q = id ? query : rest
  const owner = ref.handle
  const from = owner.opened === false ? owner.ready().then(() => source(ref, q)) : source(ref, q)
  const diff = changes ? differ(ref.kind === 'single' || ref.kind === 'lane') : null
  return bindStream(owner, snapshotStream(from, diff), opts)
}

function source(ref, q) {
  const live = ref.handle._live?.[ref.name]
  if (live) {
    return { src: subscribe({ get: () => live.get(q), watch: live.watch }), map: (res) => res }
  }
  if (ref.kind === 'handle') {
    const map = typeof q === 'string' ? (snap) => typed(snap?.data, ref.name) : (res) => res
    return { src: parentStore(ref).watch('handles', ofType(ref, standing(q))), map }
  }
  if (ref.name === 'handles') q = standing(q)
  return { src: ref.handle.store.watch(ref.name, q), map: resolving(ref) }
}

// snapshots are idempotent: a slow reader gets only the newest
function snapshotStream(from, diff) {
  let src = null
  let pending
  let wanted = false
  const out = new Readable({
    read(cb) {
      wanted = true
      flush()
      cb(null)
    },
    destroy(cb) {
      src?.destroy()
      cb(null)
    }
  })
  const flush = () => {
    if (!wanted || pending === undefined || out.destroyed) return
    const snap = pending
    pending = undefined
    wanted = out.push(diff ? diff(snap) : snap) !== false
  }
  const attach = ({ src: s, map }) => {
    if (out.destroyed) return s.destroy()
    src = s
    src.on('data', (res) => {
      pending = map(res)
      flush()
    })
    src.on('end', () => out.push(null))
    src.on('error', (err) => out.destroy(err))
  }
  if (from.then) from.then(attach, (err) => out.destroy(err))
  else attach(from)
  return out
}

// each item against the last one this reader got, so skipped snapshots fold into the next
function differ(single) {
  let last
  return (snap) => {
    const prev = last
    last = snap.data
    const changes = single ? diffOne(prev ?? null, snap.data) : diffRows(prev || [], snap.data)
    return { ...snap, changes, reset: prev === undefined }
  }
}

function diffOne(prev, next) {
  return same(prev, next) ? [] : [{ prev, next }]
}

function diffRows(prev, next) {
  const was = new Map(prev.map((row) => [row.id, row]))
  const changes = []
  for (const row of next) {
    const before = was.get(row.id) ?? null
    was.delete(row.id)
    if (!same(before, row)) changes.push({ prev: before, next: row })
  }
  for (const row of was.values()) changes.push({ prev: row, next: null })
  return changes
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * Open (or create / join / load) a child handle through a `handle`-kind ref.
 *
 * @param {Ref} ref
 * @param {string | { invite?: string, id?: string, name?: string } | undefined} [arg]
 * @returns {Promise<Context>}  The resolved child handle.
 */
export async function open(ref, arg = {}) {
  const opts = typeof arg === 'string' ? { invite: arg } : arg
  const [key, ...more] = opts && typeof opts === 'object' ? Object.keys(opts) : [null]
  // one of the three, or nothing: a typo never quietly creates a handle
  const known = key === undefined || (OPENS.has(key) && typeof opts[key] === 'string')
  if (more.length || !known) {
    throw CeroError.INVALID('open takes an invite, { invite }, { id }, { name } or nothing')
  }
  if (key === 'invite') return ref.handle._join(opts.invite, ref.name)
  if (key === 'id') return ref.handle._load(ref.name, opts.id)
  return ref.handle._create(ref.name, opts)
}

const OPENS = new Set(['invite', 'id', 'name'])

/**
 * Mint an invite code into a handle. With `from`, a handle you and the member it is made `to` are
 * both in, nobody passes the code on: her devices find it in `from` while they have it open, join
 * on their own, and the handle shows up in her list. Taken back with `revoke`. With `from` it
 * rejects `DENIED` when you cannot write in `from`, `UNKNOWN` when she or none of her devices is in
 * `from`, `INVALID` when she is a member already or has one waiting.
 *
 * @param {Context} ctx
 * @param {import('@cero-base/core/pairing').InviteOpts & { from?: Context }} [opts]
 * @returns {Promise<string>}
 */
export async function invite(ctx, opts = {}) {
  // checked before anything crosses to the worker, which would carry an ArrayBuffer or a Map as {}
  if (!isOptions(opts)) throw CeroError.INVALID('invite options are an object')
  return ctx._invite(opts)
}

/**
 * Kill an invite, for every member.
 *
 * @param {Context} ctx
 * @param {string} code  The code `invite` returned, or the id its `invites` row holds.
 * @returns {Promise<boolean>}  Whether it was live.
 */
export function revoke(ctx, code) {
  return ctx._revoke(code)
}

/**
 * Rotate a handle's key now: a new epoch sealed to its members, so one removed before it reads
 * nothing written after. Needs the remove permission. A removal by an admin or the owner rotates
 * it as it resolves; this is for any other time.
 *
 * @param {Context} ctx
 * @returns {Promise<{ epoch: number }>}
 */
export function rotate(ctx) {
  return ctx._rotate()
}

/**
 * Write atomically: every write `fn` makes through `tx`, the context it is handed, lands as one
 * batch, or none does. Reads through `tx` see the handle as it was before the batch. Not available
 * over RPC.
 *
 * @template T
 * @param {Context} ctx
 * @param {(tx: Context) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export function tx(ctx, fn) {
  return ctx._tx(fn)
}

/**
 * Let in a join waiting on a `confirm` invite. `role` is the invite's by default, never above it.
 *
 * @param {Context} ctx
 * @param {{ id: string }} request  A row of `ctx.requests`.
 * @param {{ role?: string }} [opts]
 * @returns {Promise<void>}
 */
export function accept(ctx, request, { role } = {}) {
  return ctx._answer(request.id, { accept: true, role })
}

/**
 * Turn away a join waiting on a `confirm` invite. The joiner's `open` rejects with `DENIED`. On a
 * ring of `me.local.rings`, turn down the room's call: it stops ringing your devices, and goes on
 * for the others unless every member it rang turned it down before anyone answered.
 *
 * @param {Context} ctx
 * @param {{ id: string }} request  A row of `ctx.requests`, or the room's ring.
 * @param {string} [reason]
 * @returns {Promise<void>}
 */
export function deny(ctx, request, reason = '') {
  return ctx._answer(request.id, { accept: false, reason })
}

/**
 * Whether a member is out of a handle for good, as this device has seen it: `'removed'` by another
 * member, `'left'` on her own, or null while she is a member, never was one, or her going has not
 * reached this device. Someone let in again after is a member: null.
 *
 * @param {Context} ctx
 * @param {string} id  The member's id.
 * @returns {Promise<'removed' | 'left' | null>}
 */
export function removed(ctx, id) {
  return ctx._removed(id)
}

/**
 * Quit a handle for good: its row reads `leaving`, then `left` once the handle holds it, and it closes.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export function leave(ctx) {
  return ctx._leave()
}

/**
 * Stop using a context on this device; everything stays. Closing the root closes it all. On a line,
 * this device leaves the call: it goes on for the others, and ends with the last device on it.
 *
 * @param {Context | Line} ctx
 * @returns {Promise<void>}
 */
export function close(ctx) {
  return ctx.close()
}

/**
 * Start a call in a room, ringing the members `to` names, every other member without it, or join
 * the call going there. The same room gives the same line until it closes. Needs the `calls()`
 * extension in the build: without it `INVALID`. `stream`, the camera and microphone, goes to every
 * device on the call where WebRTC runs, the UI.
 *
 * @param {Context} room
 * @param {{ to?: string[], stream?: MediaStream }} [opts]
 * @returns {Promise<Line>}
 */
export async function dial(room, opts = {}) {
  if (!isOptions(opts)) throw CeroError.INVALID('dial options are an object')
  if (opts.stream != null) media(opts.stream)
  return room._dial(opts)
}

/**
 * Send a stream on a line where WebRTC runs: on `line` the camera and microphone, in place of the
 * ones before; on `line.screen` a screen, beside them. In a worker with no UI it does nothing.
 *
 * @param {Line | Ref} target  A line, or its `screen`.
 * @param {MediaStream} stream
 * @returns {Promise<void>}
 */
export function share(target, stream) {
  const [line, kind] = shared(target)
  return line._share(kind, media(stream))
}

/**
 * Stop the stream `share` or `dial` sent on `line`, or the screen on `line.screen`. The app's tracks
 * stay as they are.
 *
 * @param {Line | Ref} target
 * @returns {Promise<void>}
 */
export function unshare(target) {
  const [line, kind] = shared(target)
  return line._share(kind, null)
}

function shared(target) {
  if (target?.kind === 'lane' && target.name === 'screen' && target.handle?._share) {
    return [target.handle, 'screen']
  }
  if (typeof target?._share === 'function') return [target, 'camera']
  throw CeroError.INVALID('share takes a line or line.screen')
}

function media(stream) {
  if (typeof stream?.getTracks !== 'function') throw CeroError.INVALID('a stream is a MediaStream')
  return stream
}

/**
 * End a call for everyone on it: every line of it closes.
 *
 * @param {Line} line
 * @returns {Promise<void>}
 */
export function end(line) {
  if (typeof line?._finish !== 'function') {
    throw CeroError.INVALID('end takes a line, as cero.dial gives it')
  }
  return line._finish()
}

/**
 * Pause a lane of a line, `line.audio` or `line.video`: every device on the call sees it.
 *
 * @param {Ref} lane
 * @returns {Promise<void>}
 */
export function mute(lane) {
  return toggle(lane, false)
}

/**
 * Turn a lane paused with `mute` back on.
 *
 * @param {Ref} lane
 * @returns {Promise<void>}
 */
export function unmute(lane) {
  return toggle(lane, true)
}

function toggle(lane, on) {
  if (!LANES.includes(lane?.name) || typeof lane.handle?._lane !== 'function') {
    throw CeroError.INVALID(`mute takes line.${LANES.join(' or line.')}`)
  }
  return lane.handle._lane(lane.name, on)
}

/**
 * Give up a join still waiting for an answer, for good: it is not resumed on the next boot.
 *
 * @param {Context} me
 * @param {string} code
 * @returns {Promise<boolean>}  Whether a join was waiting.
 */
export function cancel(me, code) {
  return me._cancel(code)
}

/**
 * The app goes to the background: networking, storage and the Bluetooth radio pause together,
 * and every context reports `status.suspended`. On `me` only.
 *
 * @param {Context} me
 * @returns {Promise<void>}
 */
export function suspend(me) {
  return me._suspend()
}

/**
 * The app is back in the foreground: everything `suspend` paused resumes. On `me` only.
 *
 * @param {Context} me
 * @returns {Promise<void>}
 */
export function resume(me) {
  return me._resume()
}

/**
 * Mark a handle as the one in use: it ranks first on the swarm, searching and announcing. Handles are
 * otherwise ranked by their last update.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export async function activate(ctx) {
  return ctx._active(true)
}

/**
 * Rank a handle last: it is on the swarm only while a slot is spare, until something lands in it.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export async function deactivate(ctx) {
  return ctx._active(false)
}

/**
 * A push the platform delivered, as bytes: the handle it is about and the ref the write was on,
 * verified against this device's own data, or `null` for a forged one or one about no handle here.
 *
 * @param {Context} me
 * @param {Uint8Array} payload
 * @returns {Promise<{ id: string, type: string, name: string | null, newer: boolean, ref: string | null, row: object | null } | null>}
 */
export async function receive(me, payload) {
  if (me.parent) throw CeroError.INVALID("receive is the app's, on me")
  return me._receive(payload)
}

/**
 * Send a value to an address, signed by this identity. Resolves once the outbox keeps it; it is
 * delivered in the background, from a mirror too when the owner is offline. `keep: false` erases
 * this device's copy once a device or a mirror stored it.
 *
 * @param {Context} me
 * @param {string} address  As `cero.address(secret)` gives it.
 * @param {unknown} data
 * @param {{ keep?: boolean }} [opts]
 * @returns {Promise<void>}
 */
export function send(me, address, data, opts) {
  return me._send(address, data, opts)
}

/**
 * Receive what is sent to the address `secret` owns, with its id and who sent it. A message stays
 * until `fn` resolves, and one it did not finish comes again on the next start, under the same id;
 * anything unsigned or signed for another address is dropped. `keep: false` erases each message
 * from this device once handled. Where cero runs only, not over RPC.
 *
 * @param {Context} me
 * @param {Uint8Array} secret
 * @param {(data: unknown, mail: { id: string, from: string, device: string }) => unknown} fn
 * @param {{ keep?: boolean }} [opts]
 * @returns {() => Promise<void>}  Stops receiving.
 */
export function inbox(me, secret, fn, opts) {
  return me._inbox(secret, fn, opts)
}

/**
 * Reveal the recovery phrase.
 *
 * @param {Context} me
 * @returns {Promise<string>}
 */
export function phrase(me) {
  return me._phrase()
}

/**
 * Turn the device's Bluetooth radio on or off, on `opts.topic` or else the default topic: the one
 * `cero()` opened with, or the channel's own. On, it links with the devices in range on the same
 * channel and topic, and everything syncs and joins over those links as over the internet.
 * Nothing is stored: the app sets it at every start.
 *
 * @param {Context} ctx
 * @param {boolean} on
 * @param {{ topic?: string }} [opts]
 * @returns {Promise<void>}
 */
export async function nearby(ctx, on, opts = {}) {
  return ctx._nearby(on, opts)
}
