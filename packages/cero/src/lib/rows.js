import { CeroError } from '@cero-base/core/errors'
import { equalFields, filter, isOptions, subscribe } from '@cero-base/core/utils'
import { STATUS, HANDLE_ENDED } from './constants.js'

const HANDLES = new Set([STATUS.ASKING, STATUS.JOINING, STATUS.IN, STATUS.LEAVING, ...HANDLE_ENDED])

function validate(meta, query) {
  if (!meta?.fields) return
  const keys = equalFields(query)
  if (Array.isArray(query.fields)) keys.push(...query.fields)
  for (const key of keys) {
    if (!meta.fields.includes(key)) throw CeroError.INVALID('unknown filter ' + key)
  }
}

export function stored(meta, row) {
  if (!meta || !row) return row
  for (const key of meta.files ?? []) {
    const file = row[key]
    if (file == null || typeof file === 'string') continue
    if (typeof file.id !== 'string') throw CeroError.INVALID('file ' + key)
    row = { ...row, [key]: file.id }
  }
  if (meta.verb === 'handle' && row.status !== undefined && !HANDLES.has(row.status)) {
    throw CeroError.INVALID('handle status')
  }
  if (meta.verb === 'member' && row.status === STATUS.IN) {
    const { status, ...member } = row
    return member
  }
  if (meta.authored === undefined) return row
  if (!('memberId' in row || 'index' in row || 'createdBy' in row || 'updatedBy' in row)) return row
  const { createdBy, updatedBy, index, ...app } = row
  if (!meta.fields?.includes('memberId')) delete app.memberId
  return app
}

// Live collections have no database index. Use the same field and range predicates.
export function page(rows, query) {
  if (typeof query === 'string') return { data: rows.find((row) => row.id === query) ?? null }
  const { limit, ...where } = query ?? {}
  const matches = filter(rows, where)
  return { data: limit === undefined ? matches : matches.slice(0, limit), total: matches.length }
}

function options(meta, query) {
  if (query == null || typeof query === 'string') return query
  if (!isOptions(query)) throw CeroError.INVALID('expected an id or a query')
  const { offset = 0, limit, ...where } = query
  for (const key of Object.keys(where)) {
    if (where[key] === undefined) delete where[key]
    else if (Array.isArray(where[key])) where[key] = where[key].slice()
  }
  validate(meta, where)
  const valid = (n) => Number.isSafeInteger(n) && n >= 0
  if (!valid(offset) || (limit !== undefined && (!valid(limit) || !valid(offset + limit)))) {
    throw CeroError.INVALID('invalid limit or offset')
  }
  const { status = [] } = where
  for (const code of Array.isArray(status) ? status : [status]) {
    if (!valid(code)) throw CeroError.INVALID('invalid status')
    if (meta?.verb === 'handle' && !HANDLES.has(code)) throw CeroError.INVALID('handle status')
  }
  if (limit !== undefined) where.limit = limit + offset
  return where
}

export function reading({ name, store }, query) {
  const type = store.refs[name]?.kind === 'handle' ? name : null
  if (type) name = 'handles'
  const meta = store.refs[name]
  let where = options(meta, query)
  if (meta?.verb === 'handle' && typeof query !== 'string') {
    where = { status: STATUS.IN, ...where, ...(type && { type }) }
  }
  const { limit = null, offset = 0 } = query ?? {}
  function show({ data, total = data?.length }) {
    if (!Array.isArray(data)) return { data: type && data?.type !== type ? null : data }
    if (offset) data = data.slice(offset)
    return { data, size: data.length, limit, offset, total }
  }
  if (meta?.verb === 'member' && typeof query === 'string' && store.getMember) {
    const get = () => member(store, name, query)
    const watch = () => subscribe({ get, watch: (fn) => store.onUpdate(name, fn) })
    return { get, watch, show }
  }
  return { get: () => store.get(name, where), watch: () => store.watch(name, where), show }
}

// A list holds current members only. An id also identifies someone who has left.
async function member(store, name, id) {
  const { data } = await store.get(name, id)
  if (data) return { data: { ...data, status: STATUS.IN } }
  const gone = await store.getMember(id)
  if (!gone || gone.status === 'member') return { data: null }
  const status = gone.status === 'removed' ? STATUS.REMOVED : STATUS.LEFT
  return { data: { id, status, removedBy: gone.by } }
}
