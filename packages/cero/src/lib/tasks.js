import ReadyResource from 'ready-resource'
import AbortController from 'bare-abort-controller'
import b4a from 'b4a'
import c from 'compact-encoding'
import { CeroError } from '@cero-base/core/errors'
import { get, put, del } from '../operators/crud.js'

class Tasks extends ReadyResource {
  static operations = {}

  static tasked(operator) {
    Tasks.operations[operator.name] = operator
    const run = (ctx, ...args) => ctx.entry.me.device.tasks.run(operator, ctx, ...args)
    run.start = (ctx, ...args) => ctx.entry.me.device.tasks.start(operator, ctx, ...args)
    return run
  }

  constructor({ table, operations = Tasks.operations, resolve, release = () => {}, onerror }) {
    super()
    this.table = table
    this.operations = operations
    this.resolve = resolve
    this.release = release
    this.onerror = onerror
    this.running = new Map()
    this._paused = null
    this._saving = new Set()
  }

  async _open() {
    for (const row of (await get(this.table)).data) this._start(row).loud = true
  }

  _close() {
    this.resume()
  }

  async run(op, ctx, ...args) {
    return (await this._task(op, ctx, args)).done
  }

  async start(op, ctx, ...args) {
    const task = await this._task(op, ctx, args)
    task.loud = true
  }

  unheard(op, match) {
    const name = this._name(op)
    for (const task of this.running.values()) {
      if (task.row.op === name && match(task.row.args)) task.loud = true
    }
  }

  async _task(op, ctx, args) {
    const saving = this._save(this._name(op), ctx.id, c.encode(c.any, args))
    this._saving.add(saving)
    try {
      const kept = await saving
      if (this.closing) throw CeroError.CLOSED('tasks')
      return this._start(kept, ctx)
    } finally {
      this._saving.delete(saving)
    }
  }

  suspend() {
    this._paused ??= Promise.withResolvers()
  }

  resume() {
    this._paused?.resolve()
    this._paused = null
  }

  async cancel(op, match) {
    const name = this._name(op)
    const given = [...this.running.values()].filter(({ row }) => row.op === name && match(row.args))
    for (const task of given) task.stop.abort()
    await Promise.allSettled(given.map((task) => task.done))
    return given.length > 0
  }

  async flush() {
    await Promise.allSettled(this._saving)
    while (this.running.size) {
      await Promise.allSettled([...this.running.values()].map((task) => task.done))
    }
  }

  _name(op) {
    return Object.keys(this.operations).find((name) => this.operations[name] === op)
  }

  async _save(op, scope, args) {
    const id = b4a.toString(c.encode(c.any, [op, scope, args]), 'hex')
    const { data } = await get(this.table, id)
    return data ?? (await put(this.table, { id, op, scope, args })).data
  }

  _start(kept, live = null) {
    if (!this.running.has(kept.id)) {
      const row = { ...kept, args: c.decode(c.any, kept.args) }
      const stop = new AbortController()
      const done = this._run(row, live, stop.signal)
      done.catch(() => {})
      this.running.set(row.id, { row, stop, done, loud: false })
    }
    return this.running.get(kept.id)
  }

  async _run(row, live, signal) {
    let ctx = live
    try {
      if (this._paused) await gate(this._paused.promise, signal)
      if (this.closing || signal.aborted) throw CeroError.CLOSED('tasks')
      ctx ??= await this.resolve(row.scope)
      if (!ctx) return await this._end(row, null, 'gone')
      const value = await this.operations[row.op](ctx, ...row.args, signal)
      await this._end(row, ctx, 'done')
      return value
    } catch (err) {
      const cut = err.code === 'CLOSED' && !signal.aborted
      if (!cut) await this._end(row, ctx, 'failed').catch(() => {})
      const unheard = this.running.get(row.id)?.loud && !cut && !signal.aborted && !this.closing
      if (unheard) this.onerror(err)
      throw signal.aborted ? CeroError.CANCELLED(row.op + ' cancelled') : err
    } finally {
      if (ctx && !live) await this._release(ctx)
      this.running.delete(row.id)
    }
  }

  async _release(ctx) {
    try {
      await this.release(ctx)
    } catch (err) {
      this.onerror(err)
    }
  }

  async _end(row, ctx, out) {
    if (this.closing) throw CeroError.CLOSED('tasks')
    ctx?.trace('task', { op: row.op, out })
    await del(this.table, row.id)
  }
}

function gate(resumed, signal) {
  return new Promise((resolve) => {
    resumed.then(resolve)
    signal.addEventListener('abort', resolve)
  })
}

export { Tasks }
