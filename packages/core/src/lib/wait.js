import { CeroError } from './errors.js'
import { inTurn } from './utils.js'

/**
 * Wait for `promise`, at most `ms`.
 *
 * @param {Promise<unknown>} promise
 * @param {number} ms
 * @returns {Promise<void>}
 */
export async function capped(promise, ms) {
  let timer = null
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, ms)
  })
  try {
    await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * @template T
 * @param {Promise<T>} promise
 * @param {number} [ms]
 * @returns {Promise<{ value: T } | null>}  Null once `ms` passed with no answer.
 */
export function bounded(promise, ms = 2000) {
  let timer = null
  const bound = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
    timer.unref()
  })
  const read = promise.then((value) => ({ value }))
  return Promise.race([read, bound]).finally(() => clearTimeout(timer))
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
    let busy = false
    let again = false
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
    const run = async () => {
      if (settled) return
      if (coalesce && busy) {
        again = true
        return
      }
      busy = true
      try {
        do {
          again = false
          const value = await check()
          if (value !== undefined) return done(null, value)
        } while (coalesce && again && !settled)
      } catch (err) {
        done(err)
      } finally {
        busy = false
      }
    }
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
