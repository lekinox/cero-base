// From packages/cero after build:test, run N=10000 npx brittle-bare test/manual/reads.js
import test from 'brittle'
import process from 'process'
import { cero } from '../../src/index.js'
import { Snapshots } from '../../src/lib/changes.js'
import { makeTestnet, spec } from '../utils.js'

const count = Number(process.env.N || 10000)
const warmup = 5
const runs = warmup + 31
const position = (i) => Math.floor((i * count) / runs)
const idOf = (i) => String(i).padStart(String(count).length, '0')
const now = () => Number(process.hrtime.bigint()) / 1e6

async function measure(label, run) {
  const samples = []
  for (let i = 0; i < runs; i++) {
    const start = now()
    await run(i)
    if (i >= warmup) samples.push(now() - start)
  }
  samples.sort((a, b) => a - b)
  const median = samples[Math.floor(samples.length / 2)]
  console.log(label, median.toFixed(4), 'ms median')
}

test(`reads and changes with ${count} rows`, async (t) => {
  const { bootstrap } = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap })
  t.teardown(() => cero.close(me), { order: 5 })
  for (let start = 0; start < count; start += 500) {
    await cero.tx(me, async (tx) => {
      for (let i = start; i < Math.min(count, start + 500); i++) {
        await cero.put(tx.messages, { id: idOf(i), text: 'message ' + i })
      }
    })
  }
  for (let i = 0; i < count; i++) {
    await cero.put(me.local.tasks, { id: idOf(i), text: 'task ' + i })
  }

  // Run the control before any full scans can warm the decoder.
  await measure('latest 20 messages', async () => {
    const { data } = await cero.get(me.messages, { reverse: true, limit: 20 })
    if (data.length !== Math.min(20, count) || data[0].index !== count) {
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
  const middle = Math.floor(count / 2)
  const id = idOf(middle)
  const stream = cero.watch(me.messages, { changes: true })
  const it = stream[Symbol.asyncIterator]()
  const initial = (await it.next()).value
  t.is(initial.changes.length, count)
  await measure('latest 20 messages with total while watched', async () => {
    const result = await cero.get(me.messages, { reverse: true, limit: 20, total: true })
    if (result.total !== count || result.data[0].id !== idOf(count - 1)) {
      throw new Error('wrong watched page')
    }
  })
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
  snapshots.destroy()
})
