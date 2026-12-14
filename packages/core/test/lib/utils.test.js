import test from 'brittle'
import { track } from '../../src/lib/wait.js'

import {
  can,
  filter,
  hasKey,
  keysOf,
  sameBytes,
  WRITE,
  INVITE,
  ASSIGN,
  REMOVE,
  inTurn,
  subscribe
} from '../../src/lib/utils.js'

test('packed device keys keep their boundaries and reject partial lists', (t) => {
  const bytes = new Uint8Array(64)
  bytes[32] = 1
  const before = bytes.slice()
  const keys = keysOf(bytes)
  t.is(keys.length, 2)
  t.ok(hasKey(keys, bytes.slice(32)))
  t.absent(sameBytes(keys[0], keys[1]))
  t.alike(keysOf(bytes.subarray(0, 63)), [])
  t.alike(keysOf(), [])
  t.alike(bytes, before)
})

test('can: the permissions each role has, as the docs list them', (t) => {
  const table = {
    owner: [true, true, true, true],
    admin: [true, true, true, true],
    member: [true, true, false, false],
    reader: [false, false, false, false]
  }
  for (const [role, row] of Object.entries(table)) {
    t.alike(
      [WRITE, INVITE, ASSIGN, REMOVE].map((perm) => can(role, perm)),
      row,
      role
    )
  }
})

test('can: a permission it does not know is INVALID, not a guess', (t) => {
  for (const perm of ['delete', 'read', 'admin', '']) {
    t.exception(() => can('admin', perm), /INVALID/, JSON.stringify(perm))
  }
  t.is(can('nobody', WRITE), false, 'an unknown role grants nothing')
})

test('filter: status lists keep row order, never duplicate rows and apply before the limit', (t) => {
  const rows = [{ id: 'a', status: 0 }, { id: 'b', status: 2 }, { id: 'c', status: 4 }, { id: 'd' }]
  const status = Object.freeze([4, 0, 4])
  t.alike(filter(rows, { status: [] }), [])
  t.alike(filter(rows, { status: [0] }), filter(rows, { status: 0 }))
  t.alike(filter(rows, { status }), [rows[0], rows[2]])
  t.alike(filter(rows, { status, reverse: true, limit: 1 }), [rows[2]])
  t.alike(filter(rows, { status, gt: 'a', lt: 'c' }), [])
})

test('filter: fields is a list of names, anything else is INVALID', (t) => {
  const rows = [
    { id: 'a', text: 'hello', note: 'x' },
    { id: 'b', text: 'x', note: 'hello' }
  ]
  t.alike(
    filter(rows, { search: 'hel', fields: ['text'] }).map((r) => r.id),
    ['a'],
    'a list searches those fields'
  )
  t.alike(filter(rows, { search: 'hel', fields: [] }).length, 2, 'an empty list searches them all')
  for (const fields of ['text', { text: true }, 1]) {
    t.exception(() => filter(rows, { search: 'hel', fields }), /INVALID/, JSON.stringify(fields))
  }
})

test('filter: a search takes ^ and ` off like any accent, with or without other accents in the text', (t) => {
  const rows = [
    { id: '1', name: 'a^b' },
    { id: '2', name: 'x`y' },
    { id: '3', name: 'José a^b' }
  ]
  t.alike(
    filter(rows, { search: 'ab' }).map((r) => r.id),
    ['1', '3']
  )
  t.alike(
    filter(rows, { search: 'xy' }).map((r) => r.id),
    ['2']
  )
  t.alike(
    filter(rows, { search: 'a^b jose' }).map((r) => r.id),
    ['3']
  )
})

test('filter: words can match different fields but a single word cannot cross fields', (t) => {
  const rows = [
    { id: 'hidden', name: 'José', note: 'a b' },
    { id: '2', name: null, note: 'José ab' }
  ]
  t.alike(filter(rows, { search: 'ab josé' }), rows)
  t.alike(filter(rows, { search: 'ab josé', fields: ['note'] }), [rows[1]])
  t.alike(filter(rows, { search: 'joseab' }), [rows[1]])
  t.alike(filter(rows, { search: 'hidden' }), [])
  t.alike(filter(rows, { search: '  ', fields: ['name'] }), rows)
})

test('filter: a limit stops the walk where slice would, whatever it is given', (t) => {
  const rows = [1, 2, 3, 4].map((n) => ({ id: String(n), n: n % 2 }))
  const ids = (query) => filter(rows, query).map((r) => r.id)
  t.alike(ids({ n: 1, limit: 1 }), ['1'])
  t.alike(ids({ reverse: true, limit: 2 }), ['4', '3'])
  t.alike(ids({ n: 0, reverse: true, limit: 1 }), ['4'])
  t.alike(ids({ limit: 2.5 }), ['1', '2'], 'a fraction rounds down')
  t.alike(ids({ limit: -1 }), ['1', '2', '3'], 'a negative one counts from the end')
  t.alike(ids({ limit: null }), [])
  t.is(filter(rows, {}), rows, 'nothing asked, the rows themselves')
})

test('inTurn: one after the other, past a failure, each failure to its own caller', async (t) => {
  const order = []
  const first = inTurn(null, async () => {
    order.push('first')
    throw new Error('first')
  })
  const second = inTurn(first, async () => {
    order.push('second')
    return 2
  })
  const third = inTurn(second, () => {
    throw new Error('third')
  })
  await t.exception(first, /first/)
  t.is(await second, 2)
  await t.exception(third, /third/)
  t.alike(order, ['first', 'second'])
})

test('subscribe coalesces changes during a read and ignores updates after close', async (t) => {
  const first = Promise.withResolvers()
  const ready = Promise.withResolvers()
  let reads = 0
  let notify
  let stops = 0
  const stream = subscribe({
    get: () => (++reads === 1 ? first.promise : 'latest'),
    watch(fn) {
      notify = fn
      return () => stops++
    }
  })
  const values = []
  stream.on('data', (value) => {
    values.push(value)
    if (value === 'latest') ready.resolve()
  })
  notify()
  notify()
  t.is(reads, 1)
  first.resolve('first')
  await ready.promise
  const closed = new Promise((resolve) => stream.once('close', resolve))
  stream.destroy()
  await closed
  await notify()
  t.alike(values, ['first', 'latest'])
  t.is(stops, 1)
  t.is(reads, 2)
})

test('a paused subscription coalesces writes without queuing every snapshot', async (t) => {
  let notify
  let value = 1
  let reads = 0
  const stream = subscribe({
    get() {
      reads++
      return { value }
    },
    watch(fn) {
      notify = fn
    }
  })
  t.teardown(() => stream.destroy())
  await new Promise((resolve) => setImmediate(resolve))
  while (value < 50) {
    value++
    await notify()
  }
  t.is(reads, 1)
  const seen = []
  for await (const row of stream) {
    seen.push(row.value)
    if (row.value === 50) break
  }
  t.alike(seen, [1, 50])
})

test('tracked writes stay pending independently and release their place even on failure', async (t) => {
  const pending = new Set()
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const a = track(pending, first.promise)
  const b = track(pending, second.promise)
  const closing = Promise.allSettled(pending)
  t.is(pending.size, 2)
  second.reject(new Error('storage failed'))
  await t.exception(b, /storage failed/)
  t.alike([...pending], [first.promise])
  first.resolve('stored')
  t.is(await a, 'stored')
  t.is(pending.size, 0)
  t.alike(
    (await closing).map((result) => result.status),
    ['fulfilled', 'rejected']
  )
})
