import { Readable } from 'streamx'
import { onAbort } from '@cero-base/core/utils'
import { CeroError } from '@cero-base/core/errors'
import { withChanges } from '../lib/changes.js'
import { HANDLE_ENDED } from '../lib/constants.js'

/**
 * @typedef {import('../lib/types.js').ListResult} ListResult
 * @typedef {import('../lib/types.js').Ref} Ref
 * @typedef {import('../lib/types.js').Row} Row
 * @typedef {import('../lib/types.js').SingleResult} SingleResult
 */

/**
 * Read from `ref`. For data refs, dispatches to the underlying store.
 *
 * @param {Ref} ref
 * @param {string | Record<string, unknown>} [query]
 * @returns {Promise<SingleResult | ListResult>}
 */
async function get(ref, query) {
  await ref.ctx?.opening
  const found = await ref.store.get(...reading(ref, query))
  const other = typeof query === 'string' && typeOf(ref) && found.data?.type !== ref.name
  return other ? { data: null } : filed(ref, found)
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
function watch(ref, query, { signal } = {}) {
  const byId = typeof query === 'string'
  const { changes, ...rows } = byId ? {} : { ...query }
  let source = null
  const stream = new Readable({
    destroy(done) {
      source?.destroy()
      done(null)
    }
  })
  const start = () => {
    if (stream.destroying) return
    source = ref.store.watch(...reading(ref, byId ? query : rows))
    const push = changes ? withChanges(stream) : (item) => stream.push(item)
    const filing = ref.ctx?.files?.store.resolving?.(ref) ?? ((item) => item)
    source.on('data', (item) => push(filing(item)))
    source.on('error', (err) => stream.destroy(err))
    source.on('close', () => stream.destroy())
  }
  Promise.resolve(ref.ctx?.opening)
    .then(start, () => stream.destroy())
    .catch((err) => stream.destroy(err))
  onAbort(signal, () => stream.destroy())
  return ref.ctx?.own?.(stream) ?? stream
}

/**
 * Insert (or overwrite by id) a row on `ref`.
 *
 * @param {Ref} ref
 * @param {Row} row
 * @param {object} [opts]
 * @returns {Promise<SingleResult>}
 */
function put(ref, row, opts) {
  return write('put', ref, row, opts)
}

/**
 * Upsert a row on `ref` — merges with the existing row and preserves `createdAt`.
 *
 * @param {Ref} ref
 * @param {Row} row
 * @param {{ upsert?: boolean }} [opts]
 * @returns {Promise<SingleResult | null>}
 */
function set(ref, row, opts) {
  return write('set', ref, row, opts)
}

/**
 * Delete a row by id (collection refs), or wipe the row (single refs).
 *
 * @param {Ref} ref
 * @param {string} [id]
 * @returns {Promise<void>}
 */
async function del(ref, id) {
  if (typeOf(ref)) {
    const { data: row } = await get(ref, id)
    if (row && !HANDLE_ENDED.includes(row.state ?? 'in')) throw CeroError.REFUSED('state')
    return write('del', { ...ref, name: 'handles' }, id)
  }
  await write('del', ref, id)
  if (ref.name === 'devices' && ref.ctx.local) await ref.ctx.sync()
}

/**
 * Invoke an `action`-kind ref (a custom mutation declared in the schema).
 *
 * @param {Ref} ref
 * @param {Row} [data]
 * @param {object} [opts]
 * @returns {Promise<void>}
 */
function call(ref, data, opts) {
  return write('call', ref, data, opts)
}

async function write(op, { ctx, name, store }, ...args) {
  try {
    if (ctx.opened === false) await ctx.opening
    const result = await store[op](name, ...args)
    ctx.trace('written', { ref: name })
    return result
  } catch (err) {
    ctx.trace('failed', { ref: name, code: err.code })
    throw err
  }
}

function reading(ref, query) {
  const { name } = ref
  const type = typeOf(ref)
  if (!type && name !== 'handles') return [name, query]
  if (typeof query === 'string') return ['handles', query]
  return ['handles', { state: 'in', ...query, ...(type && { type }) }]
}

function typeOf({ name, store }) {
  return store.refs[name]?.kind === 'handle' ? name : null
}

function filed(ref, found) {
  return ref.ctx?.files?.store.filed?.(ref, found) ?? found
}

export { get, watch, put, set, del, call }
