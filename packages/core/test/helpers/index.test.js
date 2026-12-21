import test from 'brittle'
import { select, waitFor, waitForConnection, within } from './index.js'

test('waitFor: a bare number or label cannot silently use the default timeout', async (t) => {
  for (const options of [3000, 'ready']) {
    await t.exception(
      waitFor(() => true, options),
      /options/
    )
  }
  const value = { ready: true }
  t.is(await waitFor(() => value, { timeout: 1000 }), value)
})

test('waitForConnection: a closing stream and a dropped handshake do not count', async (t) => {
  const closed = { destroying: true, flush: () => t.fail('already closing') }
  const dropped = { flush: () => false }
  const closing = {
    async flush() {
      this.destroying = true
      return true
    }
  }
  const gone = { flush: () => connections.delete(gone) }
  const live = { flush: () => true }
  const connections = new Set([closed, dropped, closing, gone, live])
  t.is(await waitForConnection({ connections }), live)
})

test('within: settling cancels the pending deadline on success or failure', async (t) => {
  const { setTimeout, clearTimeout } = globalThis
  const pending = new Set()
  globalThis.setTimeout = (fn, ms, ...args) => {
    const fire = () => fn(...args)
    pending.add(fire)
    return fire
  }
  globalThis.clearTimeout = (fn) => pending.delete(fn)
  try {
    t.is(await within(Promise.resolve('ready'), 10000), 'ready')
    t.is(pending.size, 0)
    await t.exception(within(Promise.reject(new Error('closed')), 10000), /closed/)
    t.is(pending.size, 0)
    const late = within(new Promise(() => {}), 10000)
    for (const expire of pending) expire()
    t.is(await late, null)
  } finally {
    globalThis.setTimeout = setTimeout
    globalThis.clearTimeout = clearTimeout
  }
})

test('partition: file timeouts stay local and a case can override the default', (t) => {
  const registered = []
  const run = () => {}
  const record = (name, options, fn) => registered.push([name, options.timeout, fn])
  const first = select(record, 0, 2)
  first.test.configure({ timeout: 90000 })
  first.test('a', run)
  first.test('b', run)
  first.test('c', { timeout: 180000 }, run)
  const second = select(record, 0, 1)
  t.exception(() => second.test.configure({ solo: true }), /Only timeout/)
  second.test('d', run)
  t.alike(first.names, ['a', 'b', 'c'])
  t.alike(second.names, ['d'])
  t.alike(registered, [
    ['a', 90000, run],
    ['c', 180000, run],
    ['d', undefined, run]
  ])
  t.exception(() => first.test.configure({ timeout: 1000 }), /before/)
})
