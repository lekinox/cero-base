import test from 'brittle'
import { EventEmitter } from 'events'
import AbortController from 'bare-abort-controller'
import { within, overdue, until } from '../../src/lib/wait.js'

const tick = () => new Promise((resolve) => setImmediate(resolve))

test('within: in time it gives the value, late it rejects TIMEOUT naming what was waited for, and 0 is no limit', async (t) => {
  t.is(await within(Promise.resolve('done'), 1000, 'the answer'), 'done')
  const late = await within(new Promise(() => {}), 5, 'the answer').catch((err) => err)
  t.is(late.code, 'TIMEOUT')
  t.ok(late.message.includes('the answer'))

  const slow = Promise.withResolvers()
  const waiting = within(slow.promise, 0, 'the answer')
  await tick()
  slow.resolve('waited for')
  t.is(await waiting, 'waited for', 'with 0 it waits as long as it takes')
  const own = await within(Promise.reject(new Error('own')), 1000, 'the answer').catch((err) => err)
  t.is(own.message, 'own', 'what it rejects with is its own')
})

test('overdue: one past its time is reported and still gives its value, one in time is not reported', async (t) => {
  const slow = Promise.withResolvers()
  const reported = Promise.withResolvers()
  const waiting = overdue(slow.promise, 5, 'the close', reported.resolve)
  t.is((await reported.promise).code, 'TIMEOUT')
  slow.resolve('closed')
  t.is(await waiting, 'closed')

  const errors = []
  const fast = await overdue(Promise.resolve('fast'), 1000, 'the close', (err) => errors.push(err))
  t.is(fast, 'fast')
  t.alike(errors, [])
})

test('until: it checks at once and at each update, ends at the first yes, and listens no more', async (t) => {
  const emitter = new EventEmitter()
  const stop = new AbortController()
  let checks = 0
  let ready = false
  const waiting = until([emitter], async () => ++checks && ready, stop.signal)
  await tick()
  t.is(checks, 1, 'at once')
  emitter.emit('update')
  await tick()
  t.is(checks, 2, 'again at an update')
  ready = true
  emitter.emit('update')
  await waiting
  t.is(emitter.listenerCount('update'), 0)
})

test('until: an update that lands during a check is checked again, not lost', async (t) => {
  const emitter = new EventEmitter()
  const stop = new AbortController()
  let checks = 0
  const check = async () => {
    if (++checks === 1) emitter.emit('update')
    return checks === 2
  }
  await until([emitter], check, stop.signal)
  t.is(checks, 2)
})

test('until: an abort ends the wait, and one aborted before it starts checks nothing', async (t) => {
  const emitter = new EventEmitter()
  const stop = new AbortController()
  const waiting = until([emitter], async () => false, stop.signal)
  await tick()
  stop.abort()
  await waiting
  t.is(emitter.listenerCount('update'), 0, 'listening no more')
  let checks = 0
  await until([emitter], async () => ++checks, stop.signal)
  t.is(checks, 0)
})
