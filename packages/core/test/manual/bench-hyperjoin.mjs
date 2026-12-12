// N=1000 BURST=32 npx brittle-node test/manual/bench-hyperjoin.mjs
import test from 'brittle'
import process from 'process'
import b4a from 'b4a'
import { connectPair, makeNet, makeTestnet, once, randomTopic } from '../helpers/index.js'

const COUNT = Number(process.env.N || 1000)
const BURST = Math.min(COUNT, Number(process.env.BURST || 32))

function now() {
  return Number(process.hrtime.bigint()) / 1e6
}

test(`Hyperjoin with ${COUNT} topics and ${BURST} concurrent requests`, async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  const topics = Array.from({ length: COUNT }, () => net.join(randomTopic(), { pin: false }))
  await net.flush({ timeout: 10000 })
  const group = topics.slice(-BURST)
  const rep = net.replicator
  let refreshes = 0
  const refresh = rep.refresh.bind(rep)
  rep.refresh = (...args) => {
    refreshes++
    return refresh(...args)
  }

  async function measure(label, run) {
    const times = []
    const passes = []
    for (let i = 0; i < 13; i++) {
      const before = refreshes
      const start = now()
      await run()
      if (i < 2) continue
      times.push(now() - start)
      passes.push(refreshes - before)
    }
    const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
    console.log(label, median(times).toFixed(3), 'ms median,', median(passes), 'refreshes')
  }
  await measure('one topic flush', () => group[0].flush())
  await measure('parallel topic flushes', () => Promise.all(group.map((topic) => topic.flush())))
  await measure('parallel network flushes', () =>
    Promise.all(group.map(() => net.flush({ timeout: 10000 })))
  )
  await measure('unpin already released topics', () =>
    Promise.all(group.map((topic) => topic.deactivate()))
  )
  t.is(rep.sessions.size, COUNT)
  t.is(rep.activeSessions.length, Math.min(COUNT, net.presence.active))

  const peer = await makeNet(t, testnet)
  const writer = net.store.get({ name: 'bench' })
  await writer.ready()
  const reader = peer.store.get({ key: writer.key })
  await reader.ready()
  t.teardown(() => Promise.all([reader.close(), writer.close()]), { order: 1 })
  await connectPair(t, net, peer, writer.discoveryKey)

  async function replicate(flush) {
    const offset = writer.length
    const blocks = Array.from({ length: 16 }, (_, i) => b4a.alloc(16384, (offset + i) % 256))
    const append = writer.append(blocks)
    const pending = flush ? group.map((topic) => topic.flush()) : []
    await Promise.all([append, ...pending])
    const rows = await Promise.all(blocks.map((_, i) => reader.get(offset + i, { timeout: 10000 })))
    if (!rows.every((row, i) => b4a.equals(row, blocks[i]))) throw new Error('block mismatch')
  }
  await measure('replicate 256 KiB', () => replicate(false))
  await measure('replicate 256 KiB with topic flushes', () => replicate(true))
  t.is(reader.length, writer.length)
})

test('time to reassign one slot with no idle hold', async (t) => {
  const net = await makeNet(t, await makeTestnet(t), { presence: { active: 1, idle: 0 } })
  const waiting = net.join(randomTopic(), { pin: false })
  const current = net.join(randomTopic(), { pin: false })
  await net.flush({ timeout: 10000 })
  t.is(current.state, 'autostarted')
  const active = once(waiting.session, 'activate', 15000)
  const start = now()
  current.release()
  await active
  console.log('slot reassignment', (now() - start).toFixed(3), 'ms')
  t.is(current.state, 'inactive')
  t.is(waiting.state, 'autostarted')
})
