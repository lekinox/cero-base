import safetyCatch from 'safety-catch'
import { Readable } from 'streamx'

import { CeroError } from './errors.js'

export function destroy(resource) {
  try {
    resource.destroy()
  } catch (err) {
    safetyCatch(err)
  }
}

/**
 * Keep an operation visible to close() until it settles.
 * @template T
 * @param {Set<Promise<T>>} pending
 * @param {Promise<T>} operation
 * @returns {Promise<T>}
 */
export async function track(pending, operation) {
  pending.add(operation)
  try {
    return await operation
  } finally {
    pending.delete(operation)
  }
}

/**
 * Wait for `promise`, at most `ms`.
 *
 * @param {Promise<unknown>} promise
 * @param {number} ms
 * @returns {Promise<void>}
 */
export async function capped(promise, ms) {
  const { promise: timeout, resolve } = Promise.withResolvers()
  const timer = setTimeout(resolve, ms)
  await Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/**
 * @template T
 * @param {Promise<T>} promise
 * @param {number} [ms]
 * @returns {Promise<{ value: T } | null>}  Null once `ms` passed with no answer.
 */
export function bounded(promise, ms = 2000) {
  const { promise: bound, resolve } = Promise.withResolvers()
  const timer = setTimeout(() => resolve(null), ms)
  timer.unref()
  const read = promise.then((value) => ({ value }))
  return Promise.race([read, bound]).finally(() => clearTimeout(timer))
}

/**
 * Run `fn` once `prev` has ended, however it ended: one after the other. `fn` is awaited as it starts, so when
 * it fails at once, as a write on a database that closed while it waited, the promise that rejects is the one the
 * caller already holds. Returned from a `then`, it would be rejected for a turn with nobody holding it, and Bare
 * reports that as uncaught when a stream is destroyed in that turn.
 *
 * @template T
 * @param {Promise<unknown> | null | undefined} prev
 * @param {() => Promise<T> | T} fn
 * @returns {Promise<T>}
 */
export async function inTurn(prev, fn) {
  await prev?.catch(() => {})
  return await fn()
}

/**
 * Any number of notifications during a read require just one more read.
 * @param {() => Promise<void>} read
 */
export function coalesced(read) {
  let running = false
  let pending = false
  return async () => {
    pending = true
    if (running) return
    running = true
    try {
      while (pending) {
        pending = false
        await read()
      }
    } finally {
      running = false
    }
  }
}

/**
 * Run `fn` after the one queued under `id`, dropping the entry once the last one settles.
 *
 * @template T
 * @param {Map<string, Promise<unknown>>} turns
 * @param {string} id
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export function keyedTurn(turns, id, fn) {
  const run = inTurn(turns.get(id), fn)
  turns.set(id, run)
  const done = () => {
    if (turns.get(id) === run) turns.delete(id)
  }
  run.then(done, done)
  return run
}

/**
 * Resolve the first value `check` gives that is not undefined, checked now and on every event.
 *
 * @template T
 * @param {import('events').EventEmitter} emitter
 * @param {string[]} events
 * @param {() => T | undefined | Promise<T | undefined>} check
 * @param {{ timeout?: number, label?: string, onClose?: () => Error, onTimeout?: () => T, coalesce?: boolean }} [opts]  `coalesce`: events during a check run it once more, not once each.
 * @returns {Promise<T>}  Rejects when the emitter closes or `timeout` ms pass, unless `onClose` or `onTimeout` says otherwise.
 */
export function awaitEvent(
  emitter,
  events,
  check,
  { timeout = 0, label = 'wait', onClose, onTimeout, coalesce = false } = {}
) {
  return new Promise((resolve, reject) => {
    let settled = false
    let timer = null
    const done = (err, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      for (const event of events) emitter.off(event, run)
      emitter.off('close', close)
      if (err) reject(err)
      else resolve(value)
    }
    const read = async () => {
      if (settled) return
      try {
        const value = await check()
        if (value !== undefined) done(null, value)
      } catch (err) {
        done(err)
      }
    }
    const run = coalesce ? coalesced(read) : read
    const close = () => done(onClose ? onClose() : CeroError.CLOSED('Database'))
    if (timeout > 0) {
      timer = setTimeout(() => {
        if (onTimeout) done(null, onTimeout())
        else done(CeroError.TIMEOUT(label))
      }, timeout)
    }
    for (const event of events) emitter.on(event, run)
    emitter.once('close', close)
    run()
  })
}

/**
 * Coalesce changes while reading or waiting for the consumer. A null result skips an update.
 * @template T
 * @param {(mark: () => void) => (() => void) | void} listen
 * @param {() => Promise<T | null>} step
 * @param {{ eager?: boolean }} [opts]
 * @returns {Readable<T>}
 */
export function follow(listen, step, { eager = false } = {}) {
  let next
  let closing
  const mark = () => {
    next?.resolve()
    next = null
  }
  const start = () => {
    next = Promise.withResolvers()
    return step()
  }
  const stop = listen(mark)
  let first = eager ? start() : null
  const stream = new Readable({
    highWaterMark: 1,
    async read(cb) {
      try {
        while (!stream.destroying) {
          if (!first && next) await next.promise
          if (stream.destroying) break
          const value = await (first ?? start())
          first = null
          if (value === null) continue
          if (!stream.destroying) stream.push(value)
          break
        }
        cb(null)
      } catch (err) {
        cb(err)
      }
    },
    predestroy() {
      mark()
      closing = stop?.()
    },
    destroy(cb) {
      Promise.resolve(closing).then(() => cb(null), cb)
    }
  })
  first?.catch((err) => stream.destroy(err))
  return stream
}
