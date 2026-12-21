import { isOptions, onAbort } from '@cero-base/core/utils'
import { CeroError } from '@cero-base/core/errors'
import { Snapshots } from '../lib/changes.js'
import { reading, stored } from '../lib/rows.js'
import { HANDLE_ENDED } from '../lib/constants.js'

/**
 * @typedef {import('../lib/types.js').ListResult} ListResult
 * @typedef {import('../lib/types.js').Ref} Ref
 * @typedef {import('../lib/types.js').Row} Row
 * @typedef {import('../lib/types.js').Query} Query
 * @typedef {import('../lib/types.js').SingleResult} SingleResult
 */

/**
 * Read from `ref`. For data refs, dispatches to the underlying store.
 *
 * @param {Ref} ref
 * @param {string | Query} [query]
 * @returns {Promise<SingleResult | ListResult>}
 */
async function get(ref, query) {
  if (!ref.ctx?.opened && ref.ctx?.opening) {
    query = structuredClone(query)
    await ref.ctx.opening
  }
  const view = reading(ref, query)
  const result = view.show(await view.get())
  return ref.ctx?.files?.store.fill?.(ref, result) ?? result
}

/**
 * Read a ref as it changes. Each item is what `get(ref, query)` returns now; a slow reader gets
 * only the newest. With `changes: true` in the query each item also carries `changes`, the
 * `{ prev, next }` rows that changed since the item before, so a slow reader gets fewer items,
 * never fewer changes, and `reset`, set on the first item, whose changes list every row with
 * `prev: null`.
 *
 * @param {Ref} ref
 * @param {string | Query & { changes?: boolean }} [query]
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {import('streamx').Readable}
 */
function watch(ref, query, { signal } = {}) {
  const list = isOptions(query)
  const { changes, ...rows } = list ? structuredClone(query) : {}
  const stream = new Snapshots({ changes })
  const start = () => {
    if (stream.destroying) return
    const view = reading(ref, list ? rows : query)
    const source = view.watch()
    const fill = ref.ctx?.files?.store.resolving?.(ref)
    stream.follow(source, fill ? (found) => fill(view.show(found)) : view.show)
  }
  Promise.resolve(ref.ctx?.opening)
    .then(start, () => stream.destroy())
    .catch((err) => stream.destroy(err))
  const off = onAbort(signal, () => stream.destroy())
  if (off) stream.once('close', off)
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
const put = (ref, row, opts) => write('put', ref, row, opts)

/**
 * Upsert a row on `ref` — merges with the existing row and preserves `createdAt`.
 *
 * @param {Ref} ref
 * @param {Row} row
 * @param {{ upsert?: boolean }} [opts]
 * @returns {Promise<SingleResult>}
 */
const set = (ref, row, opts) => write('set', ref, row, opts)

/**
 * Delete a row by id (collection refs), or wipe the row (single refs).
 *
 * @param {Ref} ref
 * @param {string} [id]
 * @returns {Promise<void>}
 */
async function del(ref, id) {
  if (ref.kind === 'handle') {
    const { data: row } = await get(ref, id)
    if (row && !HANDLE_ENDED.includes(row.status)) throw CeroError.REFUSED('status')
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
const call = (ref, data, opts) => write('call', ref, data, opts)

/**
 * Bring every part of a file to this device, from the members who hold it. Gives the file once
 * all of it is here, at once if it already is; TIMEOUT when no device reachable gives the next part.
 *
 * @param {Ref} ref                       The `files` the file is in.
 * @param {string | { id: string }} file  The file, or its id.
 * @returns {Promise<SingleResult>}
 */
async function download(ref, file) {
  if (!ref.store?.download) throw CeroError.INVALID('download takes files')
  if (ref.ctx.opened === false) await ref.ctx.opening
  const id = file?.id ?? file
  await ref.store.download(id)
  return get(ref, id)
}

async function write(op, ref, ...args) {
  const { ctx, name, store } = ref
  try {
    if (ctx.opened === false) await ctx.opening
    if (!store[op]) throw CeroError.INVALID('read-only ref')
    const row = op === 'put' || op === 'set'
    const meta = store.refs[name]
    if (row) args[0] = stored(meta, args[0])
    const result = await store[op](name, ...args)
    ctx.trace('written', { ref: name })
    if (!row) return result
    if (result?.data && ctx.opened && store === ctx.database) {
      return get(ref, meta.kind === 'single' ? undefined : result.data.id)
    }
    const found = result ?? { data: null }
    return ctx.files?.store.fill?.(ref, found) ?? found
  } catch (err) {
    ctx.trace('failed', { ref: name, code: err.code, fatal: err.fatal })
    throw err
  }
}

export { get, watch, put, set, del, call, download }
