// From packages/cero after build:test, run N=10000 npx brittle-bare test/manual/reads.js
import test from 'brittle'
import process from 'process'
import { cero } from '../../src/index.js'
import { Snapshots } from '../../src/lib/changes.js'
import { makeTestnet, spec } from '../utils.js'

const COUNT = Number(process.env.N || 10000)
const WARMUP = 5
const RUNS = WARMUP + 31

function position(i) {
  return Math.floor((i * COUNT) / RUNS)
}

function idOf(i) {
  return String(i).padStart(String(COUNT).length, '0')
}

function now() {
  return Number(process.hrtime.bigint()) / 1e6
}

async function measure(label, run) {
  const samples = []
  for (let i = 0; i < RUNS; i++) {
    const start = now()
    await run(i)
    if (i >= WARMUP) samples.push(now() - start)
  }
  samples.sort((a, b) => a - b)
  const median = samples[Math.floor(samples.length / 2)]
  console.log(label, median.toFixed(4), 'ms median')
}

test(`reads and changes with ${COUNT} rows`, async (t) => {
  const { bootstrap } = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap })
  t.teardown(() => cero.close(me), { order: 5 })
  for (let start = 0; start < COUNT; start += 500) {
    await cero.tx(me, async (batch) => {
      for (let i = start; i < Math.min(COUNT, start + 500); i++) {
        await cero.put(batch.messages, { id: idOf(i), text: 'message ' + i })
      }
    })
  }
  for (let i = 0; i < COUNT; i++) {
    await cero.put(me.local.tasks, { id: idOf(i), text: 'task ' + i })
  }

  // Run the control before any full scans can warm the decoder.
  await measure('latest 20 messages', async () => {
    const { data } = await cero.get(me.messages, { reverse: true, limit: 20 })
    if (data.length !== Math.min(20, COUNT) || data[0].index !== COUNT) {
      throw new Error('wrong page')
    }
  })
  for (const ref of [me.messages, me.local.tasks]) {
    await measure(ref.name + ' by id with search', async (i) => {
      const id = idOf(position(i))
      const { data, total } = await cero.get(ref, { id, search: String(position(i)), limit: 1 })
      if (data[0]?.id !== id || total !== 1) throw new Error('wrong result')
    })
    await measure(ref.name + ' search in a 3-row range', async (i) => {
      const at = position(i)
      const query = { gte: idOf(at), lt: idOf(at + 3), search: String(at), limit: 1 }
      const { data, total } = await cero.get(ref, query)
      if (data[0]?.id !== query.gte || total !== 1) throw new Error('wrong range')
    })
  }
  await measure('message by index', async (i) => {
    const index = position(i) + 1
    const { data } = await cero.get(me.messages, { index })
    if (data.length !== 1 || data[0].index !== index) throw new Error('wrong index')
  })
  const middle = Math.floor(COUNT / 2)
  const id = idOf(middle)
  await cero.set(me.settings, { theme: 'light' })
  await measure('single record', async () => {
    const { data } = await cero.get(me.settings)
    if (data.theme !== 'light') throw new Error('wrong setting')
  })
  const latest = async () => {
    const result = await cero.get(me.messages, { reverse: true, limit: 20, total: true })
    if (result.total !== COUNT || result.data[0].id !== idOf(COUNT - 1)) {
      throw new Error('wrong page')
    }
  }
  await measure('latest 20 messages with total', latest)
  await measure('different search each read', async (i) => {
    const at = position(i)
    const query = { search: 'Message ' + at, fields: ['text'], limit: 5 }
    const { data } = await cero.get(me.messages, query)
    if (data[0]?.id !== idOf(at)) throw new Error('wrong first match')
  })
  const search = { search: 'Message ' + Math.floor(middle / 10), fields: ['text'] }
  for (const filter of [search, { text: 'message ' + middle }]) {
    const query = { ...filter, reverse: true, limit: 5 }
    const expected = await cero.get(me.messages, query)
    const read = async () => {
      const result = await cero.get(me.messages, query)
      if (result.total !== expected.total || result.data[0]?.id !== expected.data[0].id) {
        throw new Error('wrong match')
      }
    }
    if (filter.search) await measure('unwatched search', read)
    const filtered = cero.watch(me.messages, filter)
    const { value } = await filtered[Symbol.asyncIterator]().next()
    t.alike(value.data.slice(-5).reverse(), expected.data)
    await measure(filter.search ? 'watched search' : 'watched equality', read)
    filtered.destroy()
  }
  const stream = cero.watch(me.messages, { changes: true })
  const it = stream[Symbol.asyncIterator]()
  const initial = (await it.next()).value
  t.is(initial.changes.length, COUNT)
  await measure('latest 20 messages with total while watched', latest)
  await measure('write through watch delivery', async (i) => {
    const text = 'edited ' + i
    await cero.set(me.messages, { id, text })
    const { changes } = (await it.next()).value
    if (changes.length !== 1 || changes[0].next.text !== text) throw new Error('wrong change')
  })
  stream.destroy()

  // Isolate Cero's comparison from the write, database diff, and stream delivery.
  const snapshots = new Snapshots({ changes: true })
  const data = initial.data.slice()
  snapshots.show({ data })
  await measure('compare snapshots after one edit', (i) => {
    data[middle] = { ...data[middle], text: 'changed ' + i }
    const { changes } = snapshots.show({ data })
    if (changes.length !== 1 || changes[0].next.id !== id) throw new Error('wrong diff')
  })
  if (COUNT > 1) {
    await measure('compare snapshots after two distant edits', (i) => {
      for (const at of [0, COUNT - 1]) data[at] = { ...data[at], text: 'updated ' + i }
      if (snapshots.show({ data }).changes.length !== 2) throw new Error('wrong diff')
    })
  }
  snapshots.destroy()
})
