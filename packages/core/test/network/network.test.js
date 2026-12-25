import createTestnet from '@hyperswarm/testnet'
import HyperDHT from 'hyperdht'
import b4a from 'b4a'
import { discoveryKey, hash } from 'hypercore-crypto'
import process from 'process'
import { spawn } from 'child_process'

import { Duplex } from 'streamx'
import c from 'compact-encoding'

import { guard, purge } from '../../src/network/purge.js'
import { Network, channelTopic } from '../../src/network/index.js'
import { Database } from '../../src/database/index.js'
import { spec } from '../fixtures/spec/index.js'
import { Identity } from '../../src/identity/index.js'
import {
  test,
  makeStore,
  makeNet,
  makePair,
  makeTestnet,
  connectPair,
  waitFor,
  waitForConnection,
  randomTopic,
  once,
  admit,
  lifecycle
} from '../helpers/index.js'

test.configure({ timeout: 60000 })

const PEER = new URL('../fixtures/peer.js', import.meta.url).pathname
const CLOSE = new URL('../fixtures/close.js', import.meta.url).pathname

// no ceiling of its own: a slow machine waits longer, only the test's timeout fails it
function until(fn) {
  return waitFor(fn, { timeout: Infinity })
}

// ─── channel ──────────────────────────────────────────────────────────────

test('overlapping purges share one removal and hold new requests until it finishes', async (t) => {
  const key = randomTopic()
  const events = []
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  const store = {
    async _attachMaybe() {
      events.push('attach')
    },
    async purge(target) {
      t.alike(target.discoveryKey, discoveryKey(key), 'purge keeps the key it guarded')
      events.push('purge')
      started.resolve()
      await gate.promise
      events.push('done')
      return [discoveryKey(key)]
    }
  }
  guard(store)
  const input = b4a.from(key)
  const first = purge(store, input)
  input.fill(0)
  await started.promise
  const second = purge(store, b4a.from(key))
  const attached = store._attachMaybe(null, discoveryKey(key))
  gate.resolve()
  const [a, b] = await Promise.all([first, second, attached])
  t.alike(a, b)
  t.alike(events, ['purge', 'done', 'attach'])
})

test('channelTopic: no channel = identity, channel = deterministic salt', (t) => {
  const topic = randomTopic()
  t.alike(channelTopic(topic, null), topic, 'no channel → unchanged')
  t.alike(
    channelTopic(topic, 'dev'),
    hash([topic, b4a.from('dev')]),
    'channel → hash([topic, channel])'
  )
  t.alike(channelTopic(topic, 'dev'), channelTopic(topic, 'dev'), 'same channel → stable')
  t.unlike(channelTopic(topic, 'dev'), channelTopic(topic, 'prod'), 'different channels → differ')
})

test('channel: same channel connects on a shared topic', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makeNet(t, testnet, { channel: 'dev' })
  const b = await makeNet(t, testnet, { channel: 'dev' })
  await connectPair(t, a, b)
  t.ok(a.connections.size > 0, 'same-channel peers connected')
})

test('channel: different channels stay isolated on the same topic', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makeNet(t, testnet, { channel: 'dev' })
  const b = await makeNet(t, testnet, { channel: 'prod' })
  const topic = randomTopic()
  const da = a.join(topic)
  const db = b.join(topic)
  await Promise.all([da.flush(), db.flush()])
  await da.activate()
  await db.activate()
  t.teardown(() => Promise.all([da.destroy(), db.destroy()]).catch(() => {}), { order: 2 })
  t.unlike(da.session.topic, db.session.topic, 'the channels announce different topics')
  await Promise.all([da.flush(), db.flush()])
  await Promise.all([a.replicator.flush(), b.replicator.flush()])
  t.is(a.peers.size, 0, 'dev discovered no prod peer')
  t.is(b.peers.size, 0, 'prod discovered no dev peer')
  t.is(a.connections.size + b.connections.size, 0, 'no connection crossed channels')
})

// ─── lifecycle ────────────────────────────────────────────────────────────

test('relayThrough: relays only when forced or behind a randomized NAT', async (t) => {
  const testnet = await makeTestnet(t)
  const key = b4a.alloc(32, 7)
  const net = await makeNet(t, testnet, { relayThrough: [b4a.toHex(key)] })
  const relay = net.replicator.relayThrough
  t.is(relay(false, { dht: { randomized: false } }), null, 'a reachable peer connects direct')
  t.alike(relay(true, { dht: { randomized: false } }), [key], 'a failed direct try relays')
  t.alike(relay(false, { dht: { randomized: true } }), [key], 'a randomized NAT relays')
})

test('constructor: a store is required', (t) => {
  t.exception.all(() => new Network(), /store is required/)
  t.exception.all(() => new Network({ bootstrap: [] }), /store is required/)
})

test('lifecycle: its replicator is there while it is open', async (t) => {
  const testnet = await makeTestnet(t)
  const { store } = await makeStore(t)
  const net = new Network({ bootstrap: testnet.bootstrap, store })
  t.is(net.replicator, null, 'replicator not created until ready')
  t.ok(net.wakeup, 'wakeup created in constructor')

  await net.ready()
  t.ok(net.replicator, 'replicator created after ready')
  t.ok(net.wakeup, 'wakeup still present')

  await net.close()
  t.is(net.replicator, null, 'replicator cleared after close')
})

test(`lifecycle: new Network({ … }), ready opens it and close closes it, each once`, async (t) => {
  const testnet = await makeTestnet(t)
  const { store } = await makeStore(t)
  await lifecycle(t, new Network({ bootstrap: testnet.bootstrap, store }))
})

// the timers a network leaves running once it closed, in a process of its own: each would keep it alive
async function left(t, mode) {
  const testnet = await makeTestnet(t)
  const args = [CLOSE, await t.tmp(), JSON.stringify(testnet.bootstrap), mode]
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] })
  let said = ''
  child.stdout.on('data', (data) => (said += b4a.toString(data)))
  await new Promise((resolve) => child.on('exit', resolve))
  return JSON.parse(said)
}

// hyperdht's own: it holds a process for 500 ms from the moment its server listens
const ours = (ms) => ms !== 500

test('close(): its cap does not keep the process alive', async (t) => {
  t.alike((await left(t, 'close')).filter(ours), [], 'no timer of its own is left running')
})

test('flush(): a flush that settles leaves no timer to keep the process alive', async (t) => {
  t.alike((await left(t, 'flush')).filter(ours), [], 'no timer of its own is left running')
})

test('the replicator derives its own keypair', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  t.is(net.replicator.keyPair.publicKey.length, 32)
})

// ─── join: pinned by default, or in the rotation ──────────────────────────

test('join(topic) pins the topic: it announces and looks up at once', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  const topic = randomTopic()
  const input = b4a.from(topic)
  const discovery = net.join(input)
  input.fill(0)
  t.alike(discovery.session.topic, topic)
  t.is(discovery.state, 'pinned')
  t.is(net.state(topic), 'pinned')
  await discovery.destroy()
  t.is(net.state(topic), null, 'left')
})

test('join(topic, { pin: false }) leaves the topic to the rotation, which has a free slot', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  const topic = randomTopic()
  const discovery = net.join(topic, { pin: false })
  t.is(discovery.state, 'inactive', 'nothing until the rotation runs')
  await waitFor(() => discovery.state === 'autostarted')
  t.pass('took a free slot')
  await discovery.destroy()
})

test('join: a topic joined again as its last join leaves keeps its session', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  const topic = randomTopic()
  const first = net.join(topic)
  await first.flush()
  const { session } = first
  first.destroy() // not awaited
  const again = net.join(topic)
  t.is(again.session, session, 'the same session')
  t.is(net.state(topic), 'pinned')
  await again.flush()
  t.absent(session.closing, 'it never left')
  await again.destroy()
  t.is(net.state(topic), null)
})

test('join: a topic joined again while it leaves gets a new session', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  const topic = randomTopic()
  const first = net.join(topic)
  await first.flush()
  const { session } = first
  const left = first.destroy()
  await waitFor(() => session.closing !== null)
  const again = net.join(topic)
  t.not(again.session, session, 'a new session')
  await Promise.all([left, again.flush()])
  t.is(net.state(topic), 'pinned', 'the old leave left the new session alone')
  await again.destroy()
  t.is(net.replicator.sessions.size, 0)
})

test('join: a leave that lost its session to an earlier one leaves a newer session alone', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  const topic = randomTopic()
  const a = net.join(topic)
  await a.flush()
  let c = null
  a.destroy()
  // runs between the two leaves: a's takes the session down, c joins a new one, b's finds it
  queueMicrotask(() => (c = net.join(topic)))
  const b = net.join(topic)
  await b.destroy()
  t.is(net.state(topic), 'pinned', "c's session is still the topic's")
  t.is(net.join(topic).session, c.session)
})

test('join: a topic stays pinned while any join of it pins it', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  const topic = randomTopic()
  const rotating = net.join(topic, { pin: false })
  const pinned = net.join(topic)
  t.is(net.state(topic), 'pinned')
  await pinned.destroy()
  t.not(net.state(topic), 'pinned', 'back to the rotation with the pin gone')
  await waitFor(() => rotating.state === 'autostarted')
})

test('join: the same topic twice is one session, held until the last destroy', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  const topic = randomTopic()
  const a = net.join(topic)
  const b = net.join(topic)
  t.is(net.replicator.sessions.size, 1, 'one session')
  await a.destroy()
  t.is(net.state(topic), 'pinned', 'b still holds it')
  t.absent(b.destroyed)
  await b.destroy()
  t.is(net.state(topic), null)
  t.is(net.replicator.sessions.size, 0)
})

test('join: invalid topic throws', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  t.exception.all(() => net.join(null), /topic/)
  t.exception.all(() => net.join('not a buffer'), /topic/)
  t.exception.all(() => net.join(b4a.alloc(16)), /topic/)
})

test('join: two peers joining a topic in the same tick meet', async (t) => {
  const testnet = await makeTestnet(t)
  for (let round = 0; round < 5; round++) {
    const a = await makeNet(t, testnet)
    const b = await makeNet(t, testnet)
    // both listen already: their announces go out together
    await Promise.all([a.flush({ timeout: 5000 }), b.flush({ timeout: 5000 })])
    const topic = randomTopic()
    a.join(topic)
    b.join(topic)
    // missed, they would look up again in ten minutes
    await until(() => a.connections.size > 0 && b.connections.size > 0)
    t.pass(`round ${round}: met`)
    await Promise.all([a.close(), b.close()])
  }
})

// ─── discovery: activate / deactivate / flush / destroy ───────────────────

test('discovery.activate() pins, deactivate() releases to the rotation', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  const topic = randomTopic()
  const discovery = net.join(topic, { pin: false })

  await discovery.activate()
  t.is(discovery.state, 'pinned')

  await discovery.deactivate()
  t.is(discovery.state, 'autostarted', 'released, and the rotation had a slot')

  await discovery.destroy()
})

test('discovery.flush() right after ready resolves once the topic is announced', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  const discovery = net.join(randomTopic())
  await discovery.flush()
  t.ok(
    discovery.session.isAnnounced,
    'announced, though the server was not listening yet at the join'
  )
  await discovery.destroy()
})

test('discovery.destroy() is idempotent', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  const topic = randomTopic()
  const discovery = net.join(topic)
  await discovery.destroy()
  t.ok(discovery.destroyed)
  await discovery.destroy()
  t.pass('second destroy() did not throw')
})

test('discovery.activate() after destroy throws', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  const topic = randomTopic()
  const discovery = net.join(topic)
  await discovery.destroy()
  await t.exception.all(() => discovery.activate(), /destroyed/)
  await t.exception.all(() => discovery.deactivate(), /destroyed/)
})

// ─── peer discovery ───────────────────────────────────────────────────────

test('two active networks on the same topic discover each other', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, b } = await makePair(t, testnet)
  await connectPair(t, a, b)
  t.pass('peers connected')
})

test('a topic in the rotation announces: a pinned peer reaches it', async (t) => {
  const testnet = await makeTestnet(t)
  const rotated = await makeNet(t, testnet)
  const pinned = await makeNet(t, testnet)
  const topic = randomTopic()
  const inbound = once(rotated, 'connection', 30000)

  const dr = rotated.join(topic, { pin: false })
  await waitFor(() => dr.state === 'autostarted')
  await dr.flush()

  const dp = pinned.join(topic)
  await dp.flush()

  await inbound
  t.pass('reached')

  await dr.destroy()
  await dp.destroy()
})

// ─── events ───────────────────────────────────────────────────────────────

test('connection event fires on peer connect with stream + info', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, b } = await makePair(t, testnet)

  let aConnArgs = null
  const seen = new Promise((resolve) => {
    a.on('connection', (stream, info) => {
      aConnArgs = { stream, info }
      resolve()
    })
  })

  const topic = randomTopic()
  const da = a.join(topic)
  const db = b.join(topic)
  await Promise.all([da.flush(), db.flush()])
  await da.activate()
  await db.activate()
  await seen

  t.ok(aConnArgs, 'connection event fired')
  t.ok(aConnArgs.stream, 'event includes stream')
  t.ok(aConnArgs.info, 'event includes info')

  await da.destroy()
  await db.destroy()
})

// ─── attach / mirrors ─────────────────────────────────────────────────────

test('channel: leaving a topic removes its swarm discovery — no announce leak', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makeNet(t, testnet, { channel: 'leak-check' })
  const disc = a.join(randomTopic())
  t.is(a.replicator.sessions.size, 1, 'joined')
  await disc.destroy()
  t.is(a.replicator.sessions.size, 0, 'left — the session is gone, topic unannounced')
})

test('peering(): a client first needed while suspended waits for resume', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makeNet(t, testnet)
  await a.suspend()
  const client = a.peering()
  t.ok(client.suspended, 'mail cannot start a connection while the network sleeps')
  await a.resume()
  t.is(a.peering(), client, 'one client per network')
  t.absent(client.suspended, 'resume reaches the client')
  await a.close()
  t.ok(client.closed, 'the client closed with the network')
  t.exception(() => a.peering(), /closed/i, 'no client on a dead swarm')
})

test('leaving releases the store even if discovery fails to close', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  const topic = net.join(randomTopic())
  const { store, session } = topic.entry
  session.destroy = async () => {
    await session.close()
    throw new Error('discovery failed')
  }
  await topic.destroy()
  t.ok(store.closed, 'the topic released its store')
})

test('attach: a core is required', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  t.exception.all(() => net.attach(null), /required/)
})

test('replicates: the store and its sessions, no other store', async (t) => {
  const { store } = await makeStore(t)
  const { store: other } = await makeStore(t)
  const net = new Network({ store: store.namespace('net') })
  t.ok(net.replicates(store), 'the root')
  t.ok(net.replicates(store.namespace('a').namespace('b')), 'a nested namespace')
  t.absent(net.replicates(other), 'another store')
})

// ─── methods after close ──────────────────────────────────────────────────

test('join after close throws', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  await net.close()
  t.exception.all(() => net.join(randomTopic()), /closed|not ready/)
})

test('close while joined: destroys discoveries', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  const d = net.join(randomTopic())
  await net.close()
  t.ok(d.destroyed, 'discovery destroyed by close')
})

// ─── exposed escape hatches ───────────────────────────────────────────────

test('replicator, dht and wakeup are exposed as public properties', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  t.ok(net.replicator, 'replicator exposed')
  t.ok(net.dht, 'dht exposed')
  t.ok(net.wakeup, 'wakeup exposed')
  t.is(typeof net.replicator.join, 'function')
  t.is(typeof net.wakeup.addStream, 'function')
})

// ─── replication ──────────────────────────────────────────────────────────

test('replication: active + active discover each other', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, b } = await makePair(t, testnet)
  const topic = randomTopic()
  const da = a.join(topic)
  const db = b.join(topic)
  await Promise.all([da.flush(), db.flush()])
  await da.activate()
  await db.activate()
  await Promise.all([waitForConnection(a), waitForConnection(b)])
  t.ok(a.connections.size >= 1, 'a has a peer')
  t.ok(b.connections.size >= 1, 'b has a peer')
  await Promise.all([da.destroy(), db.destroy()])
})

// a core in a's store, and its copy in b's
async function cores(t, a, b, blocks) {
  const writer = a.store.get({ name: 'core' })
  await writer.ready()
  for (const block of blocks) await writer.append(block)
  const reader = b.store.get({ key: writer.key })
  await reader.ready()
  t.teardown(() => Promise.all([writer.close(), reader.close()]).catch(() => {}), { order: 1 })
  return { writer, reader }
}

test('replication: a core in the store replicates between two networks', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, b } = await makePair(t, testnet)
  const { writer, reader } = await cores(t, a, b, ['alpha', 'beta', 'gamma'])

  await connectPair(t, a, b, writer.discoveryKey)
  await reader.update({ wait: true })

  t.is(reader.length, 3, 'all 3 blocks replicated')
  t.alike(await reader.get(0), b4a.from('alpha'))
  t.alike(await reader.get(2), b4a.from('gamma'))
})

test('replication: a core opened after the connection replicates too', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, b } = await makePair(t, testnet)
  await connectPair(t, a, b)
  const { reader } = await cores(t, a, b, ['late'])

  await reader.update({ wait: true })
  t.is(reader.length, 1, 'replicated on the open connection')
  t.alike(await reader.get(0), b4a.from('late'))
})

test('replication: each connection replicates the store once', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, b } = await makePair(t, testnet)
  await connectPair(t, a, b)
  t.is(a.store.streamTracker.records.length, a.connections.size, 'one stream per connection on a')
  t.is(b.store.streamTracker.records.length, b.connections.size, 'and on b')
})

test('replication: wakeup propagates appends to peers', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, b } = await makePair(t, testnet)
  const { writer, reader } = await cores(t, a, b, ['initial'])

  await connectPair(t, a, b, writer.discoveryKey)
  await reader.update({ wait: true })
  t.is(reader.length, 1, 'initial block replicated')

  // B's length grows without an explicit update
  await writer.append('woke-up')

  await until(() => reader.length >= 2)
  t.is(reader.length, 2, 'append propagated via wakeup')
  t.alike(await reader.get(1), b4a.from('woke-up'))
})

test('replication: deactivated discovery keeps existing peers', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, b } = await makePair(t, testnet)
  const { da, db } = await connectPair(t, a, b)
  t.ok(a.connections.size >= 1, 'connected before deactivate')

  await da.deactivate()
  t.not(da.state, 'pinned')

  // existing connection must remain
  t.ok(a.connections.size >= 1, 'existing connection preserved')

  await db.destroy()
})

test('replication: multiple topics on one network do not cross-talk', async (t) => {
  const testnet = await makeTestnet(t)
  // hub joins two topics; peer1 only knows topic1, peer2 only knows topic2
  const hub = await makeNet(t, testnet)
  const peer1 = await makeNet(t, testnet)
  const peer2 = await makeNet(t, testnet)

  const topic1 = randomTopic()
  const topic2 = randomTopic()

  const dhub1 = hub.join(topic1)
  const dhub2 = hub.join(topic2)
  const d1 = peer1.join(topic1)
  const d2 = peer2.join(topic2)

  await Promise.all([dhub1.flush(), dhub2.flush(), d1.flush(), d2.flush()])
  await Promise.all([dhub1.activate(), dhub2.activate(), d1.activate(), d2.activate()])

  await Promise.all([waitForConnection(peer1), waitForConnection(peer2)])

  // by peer: two that dial each other at once hold two connections until the replicator drops one
  const remotes = (net) => [
    ...new Set([...net.connections].map((c) => b4a.toHex(c.remotePublicKey)))
  ]
  const key = b4a.toHex(hub.replicator.keyPair.publicKey)
  t.alike(remotes(peer1), [key], 'peer1 connected only to hub')
  t.alike(remotes(peer2), [key], 'peer2 connected only to hub')
  t.ok(hub.connections.size >= 2, 'hub connected to both peers')

  await Promise.all([dhub1.destroy(), dhub2.destroy(), d1.destroy(), d2.destroy()])
})

// ─── suspend / resume ─────────────────────────────────────────────────────

test('suspend()/resume(): flips replicator.suspended', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  t.absent(net.suspended, 'starts not suspended')
  t.absent(net.replicator.suspended, 'replicator not suspended')

  await net.suspend()
  t.ok(net.suspended, 'Network reports suspended')
  t.ok(net.replicator.suspended, 'replicator.suspended is true')

  await net.resume()
  t.absent(net.suspended, 'Network reports not suspended')
  t.absent(net.replicator.suspended, 'replicator.suspended is false')
})

test('suspend(): idempotent — second call is a no-op', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  await net.suspend()
  await net.suspend()
  t.ok(net.suspended, 'still suspended after second suspend()')
})

test('resume(): no-op when not suspended', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  await net.resume()
  t.absent(net.suspended)
})

test('suspend(): no-op after close', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  await net.close()
  await net.suspend()
  await net.resume()
  t.pass('suspend/resume after close did not throw')
})

test('suspend() drops live connections; resume() reconnects', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, b } = await makePair(t, testnet)
  const topic = randomTopic()

  const da = a.join(topic)
  const db = b.join(topic)
  await Promise.all([da.flush(), db.flush()])
  await da.activate()
  await db.activate()
  await Promise.all([waitForConnection(a), waitForConnection(b)])
  t.ok(a.connections.size >= 1, 'a has a live connection before suspend')

  await a.suspend()
  // connections tear down asynchronously after suspend()
  await until(() => a.connections.size === 0)
  t.is(a.connections.size, 0, 'a has no live connections while suspended')

  await a.resume()
  await waitForConnection(a, 30000)
  t.ok(a.connections.size >= 1, 'a reconnected after resume')

  await da.destroy()
  await db.destroy()
})

// ─── rotation ─────────────────────────────────────────────────────────────

test('rotation: a burst of topic and network flushes shares one pass', async (t) => {
  const net = await makeNet(t, await makeTestnet(t))
  const topics = Array.from({ length: 16 }, () => net.join(randomTopic(), { pin: false }))
  await net.flush({ timeout: 10000 })
  const rep = net.replicator
  const refresh = rep.refresh.bind(rep)
  const flush = rep.flush.bind(rep)
  let rotations = 0
  let flushes = 0
  rep.refresh = () => {
    rotations++
    return refresh()
  }
  rep.flush = () => {
    flushes++
    return flush()
  }
  await Promise.all(topics.flatMap((topic) => [topic.flush(), net.flush()]))
  t.is(rotations, 1, 'one pass over all topics')
  t.is(flushes, 1, 'one flush of the shared replicator')
  t.is(rep.activeSessions.length, net.presence.active)
  await Promise.all(topics.map((topic) => topic.flush()))
  await Promise.all(topics.map((topic) => topic.deactivate()))
  t.is(rotations, 1, 'settled topics with no pins have no new work')
})

test('flush: callers share the work and keep their own timeouts', async (t) => {
  const net = await makeNet(t, await makeTestnet(t))
  await net.flush({ timeout: 10000 })
  const rep = net.replicator
  const flush = rep.flush
  const slow = Promise.withResolvers()
  let calls = 0
  let finished = false
  rep.flush = () => {
    calls++
    return slow.promise
  }
  const short = net.flush({ timeout: 1 })
  const long = net.flush({ timeout: 10000 }).then(() => {
    finished = true
  })
  await short
  t.absent(finished, 'the short timeout left the other caller waiting')
  slow.resolve()
  await long
  rep.flush = flush
  t.is(calls, 1)
})

test('rotation: a join during a refresh gets a later pass without overlapping it', async (t) => {
  const net = await makeNet(t, await makeTestnet(t))
  await net.flush({ timeout: 10000 })
  const rep = net.replicator
  const refresh = rep.refresh.bind(rep)
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  let running = 0
  let most = 0
  let passes = 0
  rep.refresh = async () => {
    most = Math.max(most, ++running)
    if (++passes === 1) {
      started.resolve()
      await release.promise
    }
    await refresh()
    running--
  }
  const first = net.flush({ timeout: 10000 })
  await started.promise
  const late = net.join(randomTopic())
  const activated = late.activate()
  release.resolve()
  await Promise.all([first, activated])
  await late.session.flush()
  t.is(most, 1)
  t.is(passes, 2)
  t.ok(late.session.isAnnounced)
})

test('rotation: the budget caps what announces, a touch ranks in, a pin never leaves', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet, { presence: { active: 2, idle: 0 } })
  const rep = net.replicator
  const pinned = net.join(randomTopic())
  const rotated = [1, 2, 3, 4].map(() => net.join(randomTopic(), { pin: false }))
  await waitFor(() => rep.activeSessions.length === 3)
  t.alike(
    rotated.map((d) => d.state),
    ['inactive', 'inactive', 'autostarted', 'autostarted'],
    'two slots, the last joined rank first'
  )
  t.is(pinned.state, 'pinned', 'outside the budget')

  rotated[0].touch()
  await waitFor(() => rotated[0].state === 'autostarted')
  t.is(rep.activeSessions.length, 3, 'still two slots and the pin')
  t.is(pinned.state, 'pinned')

  await net.flush({ timeout: 10000 })
  t.ok(rep.announcedSessions.length <= 3, `${rep.announcedSessions.length} announced`)
})

test('rotation: a topic just used announces at once, slot or not, until idle after its last use', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet, { presence: { active: 1, idle: 600 } })
  const first = net.join(randomTopic(), { pin: false })
  await waitFor(() => first.state === 'autostarted')
  const second = net.join(randomTopic(), { pin: false })
  await net.flush()
  t.is(second.state, 'inactive', 'the one slot is held')

  second.touch()
  t.is(second.state, 'pinned', 'in use, it does not wait for the slot')
  const again = Date.now() + 300
  await waitFor(() => Date.now() >= again)
  second.touch()
  const used = Date.now()
  await until(() => second.state !== 'pinned')
  const up = Date.now() - used
  t.ok(up >= 550, `it stayed up ${up} ms after its last use`)
})

test('rotation: release() ranks a topic last, the next one takes its slot', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet, { presence: { active: 1, idle: 0 } })
  const a = net.join(randomTopic(), { pin: false })
  const b = net.join(randomTopic(), { pin: false })
  await waitFor(() => b.state === 'autostarted')
  t.is(a.state, 'inactive', 'the last joined holds the slot')

  b.release()
  await waitFor(() => a.state === 'autostarted')
  t.is(b.state, 'inactive', 'released')

  b.touch()
  await waitFor(() => b.state === 'autostarted')
  t.is(a.state, 'inactive', 'ranked back in')
})

test('presence.connections caps the connections a network keeps: a device past it is told to try later', async (t) => {
  const testnet = await makeTestnet(t)
  const host = await makeNet(t, testnet, { presence: { connections: 1 } })
  const first = await makeNet(t, testnet)
  const { writer, reader } = await cores(t, host, first, ['alpha'])
  await connectPair(t, host, first, writer.discoveryKey)
  await reader.update({ wait: true })

  const second = await makeNet(t, testnet)
  const late = second.join(writer.discoveryKey)
  t.teardown(() => late.destroy().catch(() => {}), { order: 2 })
  await waitFor(() => host.replicator.stats.connects.server.refused > 0)
  t.is(host.connections.size, 1, 'the one it holds stays')
})

test('presence.connections: the network dials up to three quarters of it and never past 30, the rest waits for devices that dial in', async (t) => {
  const testnet = await makeTestnet(t)
  for (const [connections, dials] of [
    [40, 30],
    [12, 9],
    [100, 30],
    [Infinity, 30],
    [1, 1],
    [0, 0]
  ]) {
    const { replicator } = await makeNet(t, testnet, { presence: { connections } })
    t.alike([replicator._minConnections, replicator._maxConnections], [dials, connections])
  }
})

test('known: a device a topic knows is dialed by its key once the topic is on the network, announced there or not', async (t) => {
  const testnet = await makeTestnet(t)
  const quiet = await makeNet(t, testnet, { presence: { active: 1 } })
  const caller = await makeNet(t, testnet, { presence: { active: 1 } })
  for (const net of [quiet, caller]) {
    const other = net.join(randomTopic(), { pin: false })
    await waitFor(() => other.state === 'autostarted')
  }
  const topic = randomTopic()
  const far = quiet.join(topic, { pin: false })
  const near = caller.join(topic, { pin: false })
  await Promise.all([quiet.flush(), caller.flush()])
  t.is(far.state, 'inactive', 'its one slot is held by another topic')
  t.is(near.state, 'inactive')

  near.know([quiet.replicator.keyPair.publicKey])
  t.is(caller.peers.size, 0, 'off the network, the topic dials nobody')

  near.touch()
  await until(() => quiet.connections.size === 1 && caller.connections.size === 1)
  t.is(far.state, 'inactive', 'the device reached never announced the topic')

  const late = await makeNet(t, testnet)
  const pinned = late.join(randomTopic())
  await pinned.flush()
  t.is(late.connections.size, 0, 'the topic alone finds nobody')
  pinned.know([quiet.replicator.keyPair.publicKey])
  await until(() => late.connections.size === 1)
  t.pass('on the network already, the topic dials the moment it is told')
})

test('known: a device the replicator forgot is dialed again when the network resumes, and when the topic is used', async (t) => {
  const testnet = await makeTestnet(t)
  const quiet = await makeNet(t, testnet, { presence: { active: 1 } })
  const other = quiet.join(randomTopic(), { pin: false })
  await waitFor(() => other.state === 'autostarted')
  const topic = randomTopic()
  const far = quiet.join(topic, { pin: false })
  const caller = await makeNet(t, testnet)
  // pinned: on the network for good, so the topic never starts again
  const near = caller.join(topic)
  near.know([quiet.replicator.keyPair.publicKey])
  const met = () => caller.connections.size === 1 && quiet.connections.size === 1
  const apart = () => caller.connections.size === 0 && quiet.connections.size === 0
  await until(met)
  const dialed = Date.now()

  // the replicator drops a device it has not seen for 15 minutes
  const forget = () => {
    const dialer = caller.replicator.dialer
    for (const peer of dialer.peers.values()) dialer._orderedPeers.delete(peer)
    dialer.peers.clear()
  }

  forget()
  await caller.suspend()
  await waitFor(apart)
  await caller.resume()
  await until(met)
  t.pass('dialed again at the resume')

  forget()
  for (const stream of caller.connections) stream.destroy()
  await waitFor(apart)
  await waitFor(() => Date.now() >= dialed + 2000)
  near.touch()
  await until(met)
  t.pass('dialed again at a use')

  forget()
  for (const stream of caller.connections) stream.destroy()
  await waitFor(apart)
  caller.dht.emit('network-update')
  await until(met)
  t.is(far.state, 'inactive', 'dialed again at a new address: the device never announced the topic')
})

test('presence: a setting passed as undefined keeps its default', async (t) => {
  const { store } = await makeStore(t)
  const presence = { active: undefined, idle: undefined, known: undefined, connections: undefined }
  const net = new Network({ store, presence })
  t.alike(net.presence, { active: 8, idle: 30000, known: 8, connections: 40 })
})

// ─── offline: a DHT that went away ────────────────────────────────────────

test('close() settles when the DHT is gone', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  await net.join(randomTopic()).flush()
  await testnet.destroy()
  const start = Date.now()
  await net.close()
  t.ok(Date.now() - start < 3000, `closed in ${Date.now() - start} ms`)
})

test('resume() and flush() settle when the DHT is gone', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  await net.join(randomTopic()).flush()
  await net.suspend()
  await testnet.destroy()
  const start = Date.now()
  await net.resume()
  await net.flush({ timeout: 10000 })
  t.absent(net.suspended, `resumed in ${Date.now() - start} ms`)
})

function disconnect(testnet) {
  // Drop packets without releasing the UDP ports to another worker.
  for (const node of testnet.nodes) node.io.suspended = true
  return () => {
    for (const node of testnet.nodes) node.io.suspended = false
  }
}

test('resume() with a leave in flight resumes the network', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  const keep = net.join(randomTopic())
  const leaving = net.join(randomTopic())
  await Promise.all([keep.flush(), leaving.flush()])
  // offline, so the suspend-time unannounce fails and the leave has one to run at resume
  const restore = disconnect(testnet)
  await net.suspend()
  leaving.destroy()
  await net.resume()
  restore()
  t.absent(net.suspended, 'resumed')
  t.ok(net.replicator._refreshInterval, 'the rotation runs again')
  await net.flush({ timeout: 5000 })
  t.is(keep.state, 'pinned', 'the kept topic is back')
})

test('resume(): a topic left while the replicator resumes leaves once it has', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  const keep = net.join(randomTopic())
  const leaving = net.join(randomTopic())
  await Promise.all([keep.flush(), leaving.flush()])
  await net.suspend()
  // the leave starts as the replicator resumes its server, after the dht did and before its sessions do
  const { dht } = net
  const { server } = net.replicator
  const resumeDHT = dht.resume.bind(dht)
  const resumeServer = server.resume.bind(server)
  let back = false
  let left = null
  dht.resume = async (opts) => {
    await resumeDHT(opts)
    back = true
  }
  server.resume = (opts) => {
    if (back) left ||= leaving.destroy()
    return resumeServer(opts)
  }
  await net.resume()
  t.absent(net.suspended, 'resumed')
  await left
  t.is(net.replicator.sessions.size, 1, 'and the topic left')
  await net.flush({ timeout: 5000 })
  t.is(keep.state, 'pinned', 'the kept topic is back')
})

test('ten quick suspend/resume rounds end connected, nobody banned', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, b } = await makePair(t, testnet)
  await connectPair(t, a, b)
  const start = Date.now()
  for (let i = 0; i < 10; i++) {
    await a.suspend()
    await a.resume()
    await Promise.all([waitForConnection(a), waitForConnection(b)])
  }
  t.is(a.replicator.stats.bannedPeers, 0, `a banned nobody, ${Date.now() - start} ms`)
  t.is(b.replicator.stats.bannedPeers, 0, 'b banned nobody')
})

// ─── dead connections, silent nodes, lost peers ───────────────────────────

test('a connection the remote never answers on is dropped for its silence', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()
  const args = [PEER, JSON.stringify(testnet.bootstrap), b4a.toString(topic, 'hex')]
  const peer = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] })
  t.teardown(() => process.kill(peer.pid, 'SIGKILL'))
  await new Promise((resolve) => {
    peer.stdout.on('data', (data) => b4a.toString(data).includes('ready') && resolve())
  })

  const net = await makeNet(t, testnet)
  // frozen the moment we connect: whatever the handshake put on the stream, nothing more comes
  const opened = new Promise((resolve) => {
    net.once('connection', (conn) => {
      process.kill(peer.pid, 'SIGSTOP')
      resolve(conn)
    })
  })
  net.join(topic)
  const conn = await opened
  t.comment(`${conn.rawStream.bytesReceived} bytes on the stream at connect`)
  let error = null
  conn.on('error', (err) => (error = err))
  await until(() => conn.destroyed)
  t.absent(error, 'dropped by its silence, not by the transport timing out')
})

test('a DHT node that stops answering is given a second at most, and a lookup goes on without it', async (t) => {
  const testnet = await makeTestnet(t)
  const net = await makeNet(t, testnet)
  await net.join(randomTopic()).flush()
  // where dht-rpc keeps how long it waits for a node
  const { _min: min, _max: max } = net.dht.io._adt
  t.alike({ min, max }, { min: 150, max: 1000 })
  await testnet.nodes[1].destroy()
  await net.join(randomTopic()).flush()
  t.pass('looked up')
})

// one dial by key: the stream once it opens, false while the peer is not announced yet
function dial(dht, key) {
  const conn = dht.connect(key)
  conn.on('error', () => {})
  return new Promise((resolve) => {
    conn.once('open', () => resolve(conn))
    conn.once('close', () => resolve(false))
  })
}

test('back online after an outage, a device is reachable by its key again', async (t) => {
  const outage = await createTestnet(3, t)
  const port = outage.bootstrap[0].port
  const a = await makeNet(t, outage)
  await a.join(randomTopic()).flush()
  await outage.destroy()
  // dht-rpc's health calls these from timeouts and replies it counts over five-second ticks, a minute or more under load
  a.dht._offline()

  // the router is back: fresh nodes at the same bootstrap address, holding nothing about a
  const back = await createTestnet(3, { port, teardown: (fn, opts) => t.teardown(fn, opts) })
  a.dht._online()

  const b = await makeNet(t, back)
  const conn = await until(() => dial(b.dht, a.replicator.keyPair.publicKey))
  t.ok(conn, 'reached')
  conn.destroy()
})

test('a dropped connection is redialed', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, b } = await makePair(t, testnet)
  await connectPair(t, a, b)
  const [conn] = a.connections
  conn.destroy()
  await until(() => a.connections.size > 0 && !a.connections.has(conn))
  t.pass('back')
})

// a query that fails is tried again 1, 5, 20 and 60 s apart: a slow machine may need the later ones
const RETRIES = { timeout: 180000 }

test('resume(): a query that failed before the network was back runs again', RETRIES, async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makeNet(t, testnet)
  const other = await makeNet(t, testnet)
  // a link that stays up through the suspend: the device has a peer, and its queries fail all the same
  const [s1, s2] = duplexPair()
  a.inject(s1, { isInitiator: true })
  other.inject(s2, { isInitiator: false })
  const topic = randomTopic()
  const query = a.join(topic)
  await query.flush()
  await a.suspend()
  const restore = disconnect(testnet)
  await a.resume()
  await query.flush()
  t.is(query.session.discovery.stats.errors, 1, 'the resumed query failed')
  restore()
  const b = await makeNet(t, testnet)
  b.join(topic)
  // the replicator alone would query again in ten minutes
  await until(() => b.connections.size > 0)
  t.pass('a peer new to the topic found it')
  await until(() => a._relookup === null)
  t.pass('once it went through, no try waits')
})

test('resume(): queries that went through are not run again', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makeNet(t, testnet)
  const query = a.join(randomTopic())
  await query.flush()
  await a.suspend()
  await a.resume()
  await a.flush()
  const { dht } = a.replicator.stats
  const { announce } = dht
  await a.replicator.flush()
  t.is(query.session.discovery.stats.errors, 0, 'the query succeeded')
  t.is(a._relookup, null, 'no retry is scheduled')
  t.is(dht.announce, announce, 'alone on its topic, it announced once')
})

test('a topic joined while the network is away is found once it is back', RETRIES, async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makeNet(t, testnet)
  const healthy = a.join(randomTopic())
  await healthy.flush()
  const { stats } = healthy.session.discovery
  const announced = stats.announce
  const restore = disconnect(testnet)
  const topic = randomTopic()
  const query = a.join(topic)
  await query.flush()
  t.is(query.session.discovery.stats.errors, 1, 'the new topic failed')
  restore()
  const b = await makeNet(t, testnet)
  b.join(topic)
  // the replicator alone would query again in ten minutes
  await until(() => b.connections.size > 0)
  t.pass('a peer new to the topic found it')
  t.is(stats.announce, announced, 'the successful topic did not have to announce again')
})

test(
  'a query that keeps failing runs again, at once on a network event, and anew after a resume',
  RETRIES,
  async (t) => {
    const testnet = await makeTestnet(t)
    const a = await makeNet(t, testnet)
    const topic = randomTopic()
    const query = a.join(topic)
    await query.flush()
    const { stats } = query.session.discovery
    await a.suspend()
    const restore = disconnect(testnet)
    const { dht } = a.replicator.stats
    const { announce } = dht
    await a.resume()
    await until(() => stats.errors >= 2)
    t.is(stats.errors, 2)
    t.is(dht.announce, announce + 2, 'it failed at resume and again on its next try')

    // the try that waits: a try it ran would replace it once it failed
    const waiting = a._relookup
    a.dht.emit('network-update')
    await query.flush()
    t.is(stats.errors, 3)
    t.is(dht.announce, announce + 3, 'a network event runs it once more')
    t.is(a._relookup, waiting, 'at once, not as the next try, and it started no try of its own')

    const before = a._relookup
    await a.suspend()
    await a.resume()
    await query.flush()
    t.is(stats.errors, 4)
    t.ok(a._relookup && a._relookup !== before, 'suspended while a try waited, it starts over')
    restore()
    const b = await makeNet(t, testnet)
    b.join(topic)
    await until(() => b.connections.size > 0)
    t.pass('found once the network is back')
  }
)

test('a network event while a topic opens runs no query', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makeNet(t, testnet)
  const discovery = a.join(randomTopic())
  t.execution(() => a.dht.emit('network-update'))
  await discovery.flush()
})

// ─── inject: externally-established connections (design: bluetooth P1) ──────

function duplexPair() {
  let a, b
  a = new Duplex({
    write(data, cb) {
      b.push(data)
      cb(null)
    }
  })
  b = new Duplex({
    write(data, cb) {
      a.push(data)
      cb(null)
    }
  })
  return [a, b]
}

// two networks on testnets that never meet: only an injected pipe connects them
async function isolated(t) {
  const { store: storeA } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const { store: storeB } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const netA = new Network({ bootstrap: (await createTestnet(2, t)).bootstrap, store: storeA })
  const netB = new Network({ bootstrap: (await createTestnet(2, t)).bootstrap, store: storeB })
  await netA.ready()
  await netB.ready()
  t.teardown(() => Promise.all([netA.close(), netB.close()]).catch(() => {}), { order: 9 })
  return { netA, netB, storeA, storeB }
}

test('inject: the injected stream replicates the store, once', async (t) => {
  const { netA, netB } = await isolated(t)
  const { reader } = await cores(t, netA, netB, ['over', 'the', 'link'])

  const [s1, s2] = duplexPair()
  netA.inject(s1, { isInitiator: true })
  netB.inject(s2, { isInitiator: false })

  await reader.update({ wait: true })
  t.is(reader.length, 3, 'a core of the store crossed the injected link')
  t.alike(await reader.get(2), b4a.from('link'))
  t.is(netA.store.streamTracker.records.length, 1, 'one replication stream for the one link')
})

test('inject: replication + writer admission over an injected duplex, no shared DHT', async (t) => {
  const { netA, netB, storeA, storeB } = await isolated(t)
  const idA = new Identity()
  await idA.ready()
  const idB = new Identity()
  await idB.ready()

  const a = new Database({
    store: storeA,
    identity: idA,
    network: netA,
    spec,
    encryptionKey: Identity.randomBytes(32)
  })
  await a.ready()
  await a.bootstrap({ name: 'a' })
  const b = new Database({
    store: storeB,
    identity: idB,
    network: netB,
    spec,
    key: a.key,
    encryptionKey: a.encryptionKey
  })
  await b.ready()
  t.teardown(() => Promise.all([a.close(), b.close()]).catch(() => {}), { order: 5 })

  const [s1, s2] = duplexPair()
  netA.inject(s1, { isInitiator: true })
  netB.inject(s2, { isInitiator: false })

  const { data: row } = await a.put('messages', { text: 'over-the-pipe' })
  const onB = await waitFor(async () => (await b.get('messages', row.id)).data)
  t.is(onB.text, 'over-the-pipe', 'A row replicated to B over the injected stream')

  t.is(b.writable, false, 'B is not a writer yet — guards intact')

  await admit(a, b)
  await waitFor(() => b.writable)
  t.ok(b.writable, 'admission replicated over the injected stream (wakeup working)')

  const { data: back } = await b.put('messages', { text: 'reply' })
  const onA = await waitFor(async () => (await a.get('messages', back.id)).data)
  t.is(onA.text, 'reply', 'B writes converge back on A')
})

test('inject: a database opened after the injected connection still replicates', async (t) => {
  const { netA, netB, storeA, storeB } = await isolated(t)
  const [s1, s2] = duplexPair()
  netA.inject(s1, { isInitiator: true })
  netB.inject(s2, { isInitiator: false })
  t.is(netA.connections.size, 1, 'injected link counted as a connection')

  const idA = new Identity()
  await idA.ready()
  const idB = new Identity()
  await idB.ready()

  const a = new Database({
    store: storeA,
    identity: idA,
    network: netA,
    spec,
    encryptionKey: Identity.randomBytes(32)
  })
  await a.ready()
  await a.bootstrap({ name: 'a' })
  const b = new Database({
    store: storeB,
    identity: idB,
    network: netB,
    spec,
    key: a.key,
    encryptionKey: a.encryptionKey
  })
  await b.ready()
  t.teardown(() => Promise.all([a.close(), b.close()]).catch(() => {}), { order: 5 })

  const { data: row } = await a.put('messages', { text: 'late-attach' })
  const onB = await waitFor(async () => (await b.get('messages', row.id)).data)
  t.is(onB.text, 'late-attach', 'the store reached the pre-existing injected link')
})

test('an announce to nodes that reply with no token fails, and the next one lands', async (t) => {
  const testnet = await makeTestnet(t)
  const { dht } = await makeNet(t, testnet)
  const topic = randomTopic()
  const keyPair = HyperDHT.keyPair()
  for (const node of testnet.nodes) {
    const { onrequest } = node
    node.onrequest = function (req) {
      const { reply } = req
      req.reply = (value, opts) => reply.call(req, value, { ...opts, token: false })
      return onrequest.call(this, req)
    }
  }
  await t.exception(dht.announce(topic, keyPair).finished(), /No token/)
  await t.execution(dht.createServer().listen(HyperDHT.keyPair()), 'a server listens all the same')
  for (const node of testnet.nodes) delete node.onrequest
  await dht.announce(topic, keyPair).finished()
  const found = []
  for await (const { peers } of dht.lookup(topic)) found.push(...peers)
  t.ok(found.some((peer) => b4a.equals(peer.publicKey, keyPair.publicKey)))
})

test('a parallel testnet cannot answer at an offline bootstrap address', async (t) => {
  const testnet = await makeTestnet(t)
  const { port } = testnet.bootstrap[0]
  const restore = disconnect(testnet)
  const other = await createTestnet(1, { port, teardown: (fn, opts) => t.teardown(fn, opts) })
  t.not(other.bootstrap[0].port, port)
  restore()
  t.is(testnet.nodes[0].address().port, port)
})
