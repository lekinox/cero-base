import { CeroError } from '@cero-base/core/errors'
import { Live } from './changes.js'
import { LOGS } from './constants.js'
import { page } from './rows.js'

/**
 * @typedef {typeof LOGS[keyof typeof LOGS]} Level
 * @typedef {{ createdAt: number, level: Level, event: 'open' | 'close' | 'suspend' | 'resume' | 'startup' | 'write' | 'background', code?: string }} Log
 * @typedef {(entry: Log) => void | Promise<void>} Logger
 */

const lifecycle = new Set(['open', 'close', 'suspend', 'resume'])
const codes = new Set(Object.getOwnPropertyNames(CeroError).filter((key) => /^[A-Z_]+$/.test(key)))
const warnings = new Set([
  ...['REQUIRED', 'INVALID', 'INVALID_INVITE', 'DENIED', 'REFUSED', 'EXPIRED', 'CANCELLED'],
  ...['TIMEOUT', 'NOT_WRITABLE', 'NOT_READY', 'UNSUPPORTED', 'BEHIND']
])

export function level(err) {
  if (err?.fatal === true || err?.level === LOGS.CRITICAL) return LOGS.CRITICAL
  if (err?.level === LOGS.WARN || err?.level === LOGS.ERROR) return err.level
  return warnings.has(err?.code) ? LOGS.WARN : LOGS.ERROR
}

function entry(event, err) {
  const createdAt = Date.now()
  if (err === undefined) return { createdAt, event, level: LOGS.INFO }
  const code = codes.has(err?.code) ? err.code : 'UNKNOWN'
  return { createdAt, event, level: level(err), code }
}

export const onerror = (err) => console.error(entry('background', err))

// A sink can fail independently of the operation it observes.
function send(sink, row) {
  try {
    sink(row)?.catch?.(() => {})
  } catch {}
}

export function startup(sink, err) {
  if (sink) send(sink, entry('startup', err))
  throw err
}

export class Logs extends Live {
  constructor({ logs = 0, onlog, onerror }) {
    super()
    if (!Number.isSafeInteger(logs) || logs < 0) throw CeroError.INVALID('logs must be a count')
    if (onlog != null && typeof onlog !== 'function') throw CeroError.INVALID('onlog callback')
    this.refs = {
      logs: { kind: 'collection', fields: ['id', 'createdAt', 'level', 'event', 'code'] }
    }
    this.limit = logs
    this.onlog = onlog
    this.count = 0
    this.rows = []
    this.onerror = (err) => {
      this._add('background', err)
      return onerror(err)
    }
  }

  trace = (what, fields) => {
    if (what === 'failed') this._add('write', fields)
    else if (lifecycle.has(what)) this._add(what)
  }

  _add(event, err) {
    if (!this.limit && !this.onlog) return
    const row = entry(event, err)
    if (this.limit) {
      const id = String(++this.count)
      this.rows[(this.count - 1) % this.limit] = Object.freeze({ id, ...row })
      this._changed()
    }
    if (this.onlog) send(this.onlog, row)
  }

  get(name, query) {
    const start = this.limit ? this.count % this.limit : 0
    return page(this.rows.slice(start).concat(this.rows.slice(0, start)), query)
  }
}
