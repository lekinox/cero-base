// A write no peer took before the device sleeps is out of every other device's reach until it is
// back: they know its new length and none holds the block
import test from 'brittle'
import { cero, put } from '../../../src/index.js'
import { ceroOpen, makeTestnet, waitUntil } from '../helpers/index.js'

test.configure({ timeout: 45000 })

// how long a suspend waits for a peer to take the last write: Core's, in its storage
const HANDOFF = 2000

// two devices of one identity, B holding all A wrote so far, the listeners added to A's writer kept
async function pair(t) {
  const testnet = await makeTestnet(t)
  const { me: a } = await ceroOpen(t, { testnet })
  await put(a.messages, { text: 'first' })
  const { me: b } = await ceroOpen(t, { testnet, phrase: await cero.phrase(a) })
  const writer = a.database.bee.local
  const replica = b.database.store.get({ key: writer.key })
  await replica.ready()
  t.teardown(() => replica.close().catch(() => {}), { order: 1 })
  await waitUntil(() => writer.peers.length > 0 && replica.contiguousLength === writer.length)
  // B reads nothing A sends until it is let go: the block A writes next is not fetched before
  const streams = [...b.device.network.connections]
  for (const s of streams) s.pause()
  const go = () => streams.forEach((s) => s.resume())
  return { a, writer, replica, go, added: listened(writer) }
}

// each listener added to a core, with how many it had of that name before, a test's own aside
function listened(core) {
  const added = []
  core.on('newListener', (name) => {
    if (name !== 'newListener') added.push({ name, before: core.listenerCount(name) })
  })
  return added
}

test('suspend: a peer takes the last write before the device sleeps', async (t) => {
  const { a, writer, replica, go, added } = await pair(t)
  await put(a.messages, { text: 'last' })
  const last = writer.length - 1

  // B is let go once A waits for it, or once A sleeps if it never does
  writer.once('newListener', go)
  const suspending = cero.suspend(a)
  suspending.then(go)
  await suspending

  t.ok(a.device.network.suspended, 'the network sleeps')
  t.ok(await replica.has(last), 'the peer holds the last write')
  t.ok(added.length > 0, 'it waited for the peer')
  for (const { name, before } of added) {
    t.is(writer.listenerCount(name), before, `no ${name} listener left`)
  }
})

test('suspend: with no peer, nothing waits', async (t) => {
  const { me } = await ceroOpen(t)
  await put(me.messages, { text: 'alone' })
  const writer = me.database.bee.local
  t.is(writer.peers.length, 0, 'no peer')
  const added = listened(writer)

  await cero.suspend(me)

  t.ok(me.device.network.suspended, 'the network sleeps')
  t.alike(added, [], 'nothing waited for a peer')
})

test('suspend: a peer that never takes the last write does not hold the device awake', async (t) => {
  const { a, writer, replica, go, added } = await pair(t)
  await put(a.messages, { text: 'last' })
  const last = writer.length - 1

  await cero.suspend(a)
  go()

  t.ok(a.device.network.suspended, 'the network sleeps')
  t.absent(await replica.has(last), 'the peer never took it')
  t.ok(added.length > 0, 'it waited for the peer')
  for (const { name, before } of added) {
    t.is(writer.listenerCount(name), before, `no ${name} listener left`)
  }
})

test('suspend: a resume while the suspend waits lets it go at once', async (t) => {
  const { a, go } = await pair(t)
  await put(a.messages, { text: 'last' })

  const suspending = cero.suspend(a)
  const start = Date.now()
  await cero.resume(a)
  const took = Date.now() - start
  await suspending
  go()

  t.ok(took < HANDOFF, `resume took ${took} ms, the wait is ${HANDOFF}`)
  t.absent(a.device.network.suspended, 'the network stays up')
})
