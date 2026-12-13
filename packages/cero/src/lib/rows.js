import { CeroError } from '@cero-base/core/errors'
import { equalFields, filter, isOptions } from '@cero-base/core/utils'
import { STATUS } from './constants.js'

// Preserve the encoded fields and indexes shipped with earlier releases.
const STATES = [
  'asking',
  'joining',
  'in',
  'leaving',
  'left',
  'removed',
  'denied',
  'expired',
  'cancelled'
]
const HANDLES = new Map(STATES.map((name) => [STATUS[name.toUpperCase()], name]))
const COLUMNS = {
  handle: { removedBy: 'by', status: 'state' },
  request: { expiresAt: 'expires', status: 'admitted' },
  invite: { expiresAt: 'expires' },
  call: { endedAt: 'ended', status: 'answered' },
  participant: { memberId: 'member', callId: 'call', lastSeenAt: 'at' },
  ring: { rungAt: 'at', rungBy: 'by', expiresAt: 'until' }
}

export function column(meta, field) {
  if (meta.authored && field === 'updatedBy') return 'memberId'
  const names = COLUMNS[meta.view ?? meta.verb]
  return names && Object.hasOwn(names, field) ? names[field] : field
}

function shared({ memberId, ...row }) {
  row.createdBy ??= null
  row.updatedBy = memberId ?? null
  return row
}

function local({ memberId, ...row }) {
  return row
}

function callStatus({ answered, ended }) {
  if (ended) return answered ? STATUS.ENDED : STATUS.MISSED
  return answered ? STATUS.ANSWERED : STATUS.RINGING
}

const READ = {
  handle({ state, by, ...row }) {
    return { ...row, removedBy: by, status: STATUS[(state ?? 'in').toUpperCase()] }
  },
  request({ admitted, expires, ...row }) {
    return { ...row, expiresAt: expires, status: admitted ? STATUS.ADMITTED : STATUS.ASKING }
  },
  invite({ expires, ...row }) {
    return { ...row, expiresAt: expires }
  },
  call({ answered, by, ended, ...row }) {
    const status = callStatus({ answered, ended })
    return { ...shared(row), createdBy: row.createdBy ?? by, endedAt: ended, status }
  },
  participant({ call, member, at, ...row }) {
    return { ...shared(row), callId: call, memberId: member, lastSeenAt: at }
  },
  ring({ by, at, until, ...row }) {
    return { ...local(row), rungBy: by, rungAt: at, expiresAt: until }
  }
}

function mapper(meta) {
  const read = READ[meta?.view ?? meta?.verb]
  if (read) return read
  if (meta?.authored !== undefined) return meta.authored ? shared : local
}

function stateOf(status) {
  const state = HANDLES.get(status)
  if (!state) throw CeroError.INVALID('handle status')
  return state
}

const BASE = ['id', 'index', 'createdAt', 'updatedAt']
const ACTORS = ['createdBy', 'updatedBy']
const FILTERS = new WeakMap()

function validate(meta, query) {
  if (!meta?.fields) return
  let allowed = FILTERS.get(meta)
  if (!allowed) {
    allowed = new Set(meta.fields)
    if (meta.authored !== undefined) for (const key of BASE) allowed.add(key)
    if (meta.authored) for (const key of ACTORS) allowed.add(key)
    const names = COLUMNS[meta.view ?? meta.verb] ?? {}
    for (const [key, value] of Object.entries(names)) {
      allowed.delete(value)
      allowed.add(key)
    }
    if (meta.view === 'call') allowed.delete('by')
    FILTERS.set(meta, allowed)
  }
  const keys = equalFields(query)
  if (Array.isArray(query.fields)) keys.push(...query.fields)
  for (const key of keys) {
    if (!allowed.has(key)) throw CeroError.INVALID('unknown filter ' + key)
  }
}

function fields(meta, row) {
  const out = {}
  for (const key of Object.keys(row)) out[column(meta, key)] = row[key]
  if (meta.verb === 'handle' && row.status !== undefined) out.state = stateOf(row.status)
  if (meta.verb === 'request' && row.status !== undefined) {
    if (![STATUS.ASKING, STATUS.ADMITTED].includes(row.status)) {
      throw CeroError.INVALID('request status')
    }
    out.admitted = row.status === STATUS.ADMITTED
  }
  return out
}

export function stored(meta, row) {
  if (!meta || !row) return row
  for (const key of meta.files ?? []) {
    const file = row[key]
    if (file == null || typeof file === 'string') continue
    if (typeof file.id !== 'string') throw CeroError.INVALID('file ' + key)
    row = { ...row, [key]: file.id }
  }
  if (meta.verb === 'handle' || meta.view === 'ring') return fields(meta, row)
  if (meta.authored === undefined) return row
  if (!('memberId' in row || 'index' in row || 'createdBy' in row || 'updatedBy' in row)) return row
  const { memberId, createdBy, updatedBy, index, ...app } = row
  return app
}

export function written(meta, result) {
  if (!result) return { data: null }
  const map = mapper(meta)
  return map && result.data ? { data: map(result.data) } : result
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
  const { offset = 0, limit, ...rest } = query
  validate(meta, rest)
  if (meta && Array.isArray(rest.fields)) rest.fields = rest.fields.map((key) => column(meta, key))
  const valid = (n) => Number.isSafeInteger(n) && n >= 0
  if (!valid(offset) || (limit !== undefined && (!valid(limit) || !valid(offset + limit)))) {
    throw CeroError.INVALID('invalid limit or offset')
  }
  if (Array.isArray(rest.status)) {
    if (!rest.status.every(valid)) throw CeroError.INVALID('invalid status list')
    delete rest.status
  } else if (limit !== undefined) rest.limit = limit + offset
  return meta ? fields(meta, rest) : rest
}

export function reading({ name, store }, query, watch = false) {
  const type = store.refs[name]?.kind === 'handle' ? name : null
  if (type) name = 'handles'
  const meta = store.refs[name]
  let map = mapper(meta)
  let statuses = Array.isArray(query?.status) ? new Set(query.status) : null
  let where = options(meta, query)
  if (meta?.verb === 'handle' && typeof query !== 'string') {
    where = { ...(!statuses && { state: 'in' }), ...where, ...(type && { type }) }
  }
  if (type) map = (row) => (row.type === type ? READ.handle(row) : null)
  if (meta?.view === 'call' && !statuses && query?.status !== undefined) {
    const { status } = query
    where.answered = status === STATUS.ANSWERED || status === STATUS.ENDED
    if ((status === STATUS.RINGING || status === STATUS.ANSWERED) && where.ended === undefined) {
      where.ended = 0
    } else {
      statuses = new Set([status])
      delete where.limit
    }
  }
  return { name, query: where, show: project(map, watch, query, statuses) }
}

// Reuse unchanged rows within one watch so RPC only sends the changed part.
function project(map, watch, query, statuses) {
  const { limit = null, offset = 0 } = query ?? {}
  const cache = watch && map && new WeakMap()
  const one = (row) => {
    if (!map || !row) return row
    if (!cache) return map(row)
    if (!cache.has(row)) cache.set(row, map(row))
    return cache.get(row)
  }
  return ({ data, total }) => {
    if (!Array.isArray(data)) return { data: one(data) }
    if (map) data = data.map(one)
    if (statuses) {
      data = data.filter((row) => statuses.has(row?.status))
      total = data.length
    }
    if (total === undefined) total = data.length
    if (offset || statuses) data = data.slice(offset, limit === null ? undefined : offset + limit)
    return { data, size: data.length, limit, offset, total }
  }
}
