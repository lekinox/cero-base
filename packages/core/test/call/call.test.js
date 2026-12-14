import test from 'brittle'
import HyperDHT from 'hyperdht'
import Protomux from 'protomux'
import c from 'compact-encoding'
import b4a from 'b4a'
import process from 'process'
import { spawn } from 'child_process'

import { Call, Peers, Bridge } from '../../src/call/index.js'
import { getEncoding } from '../../src/lib/spec/index.js'
import {
  makeTestnet,
  makeNet,
  makeDHT,
  makeUnreachableDHT,
  makeRelay,
  waitFor,
  lifecycle
} from '../helpers/index.js'

test.configure({ timeout: 60000 })

const CLOSE = new URL('../fixtures/call.js', import.meta.url).pathname
const PEER = new URL('../fixtures/call-peer.js', import.meta.url).pathname
const HOST = '127.0.0.1'
const ID = b4a.from('call')

function hex(key) {
  return b4a.toString(key, 'hex')
}

async function makePeers(t, testnet, { dht, keyPair = HyperDHT.keyPair(), relayThrough } = {}) {
  dht ??= await makeDHT(t, testnet)
  const peers = new Peers({ dht, keyPair, relayThrough })
  await peers.ready()
  t.teardown(() => peers.close(), { order: 0 })
  return peers
}

async function makeCall(t, testnet, { dht, keyPair = HyperDHT.keyPair(), relayThrough } = {}) {
  dht ??= await makeDHT(t, testnet)
  const call = new Call({ dht, keyPair, id: 'call', relayThrough })
  await call.ready()
  t.teardown(() => call.close(), { order: 0 })
  return { call, dht, keyPair, key: keyPair.publicKey }
}

// the dials a Peers makes on this DHT, in order
function dials(dht) {
  const log = []
  const connect = dht.connect.bind(dht)
  dht.connect = (key, opts = {}) => {
    const stream = connect(key, opts)
    if (!opts.keyPair) return stream
    const dial = { relay: opts.relayThrough, stream, at: Date.now(), opened: false, closed: 0 }
    stream.on('open', () => (dial.opened = true))
    stream.on('close', () => (dial.closed = Date.now()))
    log.push(dial)
    return stream
  }
  return log
}

// both ends expose one connection, the same one
function joined(a, b) {
  const x = a.connections.get(hex(b.keyPair.publicKey))
  const y = b.connections.get(hex(a.keyPair.publicKey))
  return x && y && b4a.equals(x.handshakeHash, y.handshakeHash) ? [x, y] : null
}

async function connect(a, b) {
  a.add(b.keyPair.publicKey)
  b.add(a.keyPair.publicKey)
  return waitFor(() => joined(a, b))
}

// a local app: a UDP socket that records what reaches it
function app(t, udx, host = HOST) {
  const socket = udx.createSocket()
  socket.bind(0, host)
  const got = []
  socket.on('message', (buf, { port }) => got.push({ text: b4a.toString(buf), port }))
  t.teardown(() => socket.close(), { order: 0 })
  return {
    got,
    port: socket.address().port,
    texts: () => got.map((m) => m.text),
    send: (text, port) => socket.trySend(b4a.from(text), port, HOST)
  }
}

function bridge(t, stream, id, udx) {
  const bridge = new Bridge({ stream, id: b4a.from(id), udx })
  t.teardown(() => bridge.close(), { order: 0 })
  return bridge
}

const offer = (sdp) => ({ type: 'offer', sdp })
const answer = (sdp) => ({ type: 'answer', sdp })

// a bare dial that says the hello itself, with the timestamp the test picks
function hello(dht, keyPair, key, timestamp) {
  const stream = dht.connect(key, { keyPair })
  stream.on('error', () => {})
  const handshake = getEncoding('@cero/call-hello')
  const channel = Protomux.from(stream).createChannel({ protocol: 'cero/peers', handshake })
  channel.open({ version: 1, timestamp })
  const state = { closed: false }
  stream.on('close', () => (state.closed = true))
  return state
}

// the other end of a bridge, played by hand at the protomux level
function rogue(stream, id) {
  const channel = Protomux.from(stream).createChannel({
    protocol: 'cero/call',
    id: b4a.from(id),
    unique: false,
    handshake: c.uint,
    messages: [{ encoding: c.raw }, { encoding: c.none }]
  })
  channel.open(0)
  return channel
}

// a device in its own process that holds `key`; `mode` as the fixture reads it
function spawnDevice(t, testnet, key, mode, seed = HyperDHT.keyPair().secretKey.subarray(0, 32)) {
  const args = [PEER, JSON.stringify(testnet.bootstrap), hex(seed), hex(key), mode]
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] })
  const signal = (name) => {
    try {
      process.kill(child.pid, name)
    } catch {}
  }
  t.teardown(() => signal('SIGKILL'), { order: 0 })
  const ready = new Promise((resolve) => {
    child.stdout.on('data', (data) => b4a.toString(data).includes('ready') && resolve())
  })
  return { child, seed, signal, ready, key: HyperDHT.keyPair(seed).publicKey }
}

// a DHT whose own dials always fail: every connection to it is the other side's
function deaf(dht) {
  const connect = dht.connect.bind(dht)
  dht.connect = (key, opts = {}) => {
    const stream = connect(key, opts)
    if (opts.keyPair) queueMicrotask(() => stream.destroy())
    return stream
  }
}

// ─── construction ─────────────────────────────────────────────────────────

test('set: a peer keeps its key when the caller reuses the input buffer', async (t) => {
  const dht = await makeDHT(t, await makeTestnet(t))
  const keyPair = HyperDHT.keyPair()
  const self = hex(keyPair.publicKey)
  const peers = new Peers({ dht, keyPair })
  t.teardown(() => peers.close(), { order: 0 })
  keyPair.publicKey.fill(0)
  keyPair.secretKey.fill(0)
  t.is(hex(peers.keyPair.publicKey), self)
  t.ok(peers.keyPair.secretKey.some((byte) => byte !== 0))
  const key = HyperDHT.keyPair().publicKey
  const id = hex(key)
  peers.set([key, id, peers.keyPair.publicKey])
  key.fill(0)
  t.alike([...peers.keys], [id])
  t.is(hex(peers._peers.get(id).key), id)
  t.exception(() => peers.set([key, 'invalid']))
  t.exception(() => peers.set([key, b4a.alloc(31)]))
  t.alike([...peers.keys], [id], 'a rejected change keeps the last list')
  peers.set([])
  t.is(peers.keys.size, 0)
})

test(`lifecycle: new Peers({ … }), ready opens it and close closes it, each once`, async (t) => {
  const dht = await makeDHT(t, await makeTestnet(t))
  await lifecycle(t, new Peers({ dht, keyPair: HyperDHT.keyPair() }))
})

test(`lifecycle: new Call({ … }), ready opens it and close closes it, each once`, async (t) => {
  const dht = await makeDHT(t, await makeTestnet(t))
  const id = b4a.from('call')
  const call = new Call({ dht, keyPair: HyperDHT.keyPair(), id })
  id.fill(0)
  t.is(b4a.toString(call.id), 'call')
  await lifecycle(t, call)
})

test('constructor: each names what is missing', async (t) => {
  const testnet = await makeTestnet(t)
  const dht = await makeDHT(t, testnet)
  const keyPair = HyperDHT.keyPair()
  t.exception(() => new Peers(), /dht is required/)
  t.exception(() => new Peers({ dht }), /keyPair is required/)
  t.exception(() => new Call({ dht, keyPair }), /id is required/)
  const a = await makePeers(t, testnet, { dht })
  const b = await makePeers(t, testnet)
  const [stream] = await connect(a, b)
  t.exception(() => new Bridge({ stream, udx: dht.udx }), /id is required/)
  t.exception(() => new Bridge({ stream, id: ID }), /udx is required/)
})

// ─── connections by key ───────────────────────────────────────────────────

test('peers: two devices connect by key on the network DHT and keep the one connection both pick', async (t) => {
  const testnet = await makeTestnet(t)
  const na = await makeNet(t, testnet)
  const nb = await makeNet(t, testnet)
  const logA = dials(na.dht)
  const logB = dials(nb.dht)
  const a = await makePeers(t, testnet, { dht: na.dht })
  const b = await makePeers(t, testnet, { dht: nb.dht })

  const [x] = await connect(a, b)
  t.ok(logA.length >= 1 && logB.length >= 1, 'both sides dialed')
  // every other connection closes
  await waitFor(() =>
    [...logA, ...logB].every(
      (d) => d.closed || b4a.equals(d.stream.handshakeHash || b4a.alloc(0), x.handshakeHash)
    )
  )
  t.ok(joined(a, b), 'both sides kept the same connection')
  t.is(a.connections.size, 1)
  t.is(b.connections.size, 1)
  t.is(logA.length + logB.length, 2, 'the crossed dial settled with no redial')
})

// the two connections of a crossed dial, as each end sees them: what one sent, the other received
test('peers: both ends of a crossed dial keep the same connection', async (t) => {
  const testnet = await makeTestnet(t)
  const p = new Peers({ dht: await makeDHT(t, testnet), keyPair: HyperDHT.keyPair() })
  const conn = (name, local, remote) => ({
    name,
    local,
    remote,
    established: true,
    stream: { destroying: false, destroy() {} }
  })
  const kept = (lower, conns) => {
    const peer = { lower, current: null, conns: new Set(conns) }
    p._pick(peer)
    return peer.current.name
  }
  // a dialed x at 10 and took y at 30; b dialed y at 15 and took x at 20
  const a = kept(true, [conn('x', 10, 20), conn('y', 30, 15)])
  const b = kept(false, [conn('x', 20, 10), conn('y', 15, 30)])
  t.is(a, b, `both keep ${a}`)
  await p.close()
})

test('peers: its own key is skipped', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  a.add(a.keyPair.publicKey)
  t.is(a.keys.size, 0)
})

test('peers: a dropped connection is redialed within seconds', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  const b = await makePeers(t, testnet)
  const [first] = await connect(a, b)

  first.destroy()
  const [next] = await waitFor(
    () => {
      const pair = joined(a, b)
      return pair && pair[0] !== first && pair
    },
    { timeout: 5000 }
  )
  t.unlike(next.handshakeHash, first.handshakeHash, 'a new connection, held by both')
})

test('peers: a connection that goes silent is dropped after 3 s and dialed again', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  // it only answers, so one connection opens and no crossed dial replaces it
  const remote = spawnDevice(t, testnet, a.keyPair.publicKey, 'deaf')
  await remote.ready
  const dialed = []
  const connected = new Promise((resolve) => a.once('connection', resolve))
  a.on('connection', (stream) => dialed.push(stream))
  a.add(remote.key)
  const stream = await connected
  // a look at the packets that came, every 10 ms: `before` is the look that last saw none of her latest ones, so
  // her last packet came after it
  const { rawStream } = stream
  let packets = rawStream.packetsReceived
  let looked = Date.now()
  let before = looked
  const looking = setInterval(() => {
    if (rawStream.packetsReceived !== packets) {
      packets = rawStream.packetsReceived
      before = looked
    }
    looked = Date.now()
  }, 10)
  t.teardown(() => clearInterval(looking), { order: 0 })
  // nothing to say for longer than the idle timeout: the keepalives carry it
  const quiet = Date.now()
  await waitFor(() => Date.now() - quiet >= 4000, { timeout: 5000 })
  t.absent(stream.destroyed, 'a quiet connection stays')

  remote.signal('SIGSTOP')
  await waitFor(() => stream.destroyed, { timeout: 8000 })
  clearInterval(looking)
  // the silence runs from her last packet, which a freeze can follow by a whole keepalive: counted from the freeze,
  // the same drop reads a second short
  const ms = Date.now() - before
  t.ok(ms >= 3000, `dropped ${ms} ms after its last packet`)

  remote.signal('SIGCONT')
  await waitFor(() => dialed.length === 2, { timeout: 10000 })
  t.pass('connected again once it answers')
})

test('peers: a removed device is not dialed again and cannot dial in', async (t) => {
  const testnet = await makeTestnet(t)
  const da = await makeDHT(t, testnet)
  const db = await makeDHT(t, testnet)
  const logA = dials(da)
  const logB = dials(db)
  const a = await makePeers(t, testnet, { dht: da })
  const b = await makePeers(t, testnet, { dht: db })
  await connect(a, b)

  a.remove(b.keyPair.publicKey)
  a.remove(HyperDHT.keyPair().publicKey)
  t.is(a.keys.size, 0)
  await waitFor(() => a.connections.size === 0 && b.connections.size === 0)
  const dialed = logA.length
  const tried = logB.length
  // b still holds a: its next dial is the clock
  await waitFor(() => logB.length > tried && logB.slice(tried).every((d) => d.closed))
  t.ok(
    logB.slice(tried).every((d) => !d.opened),
    'its dial was refused'
  )
  t.is(logA.length, dialed, 'a did not dial it again')
  t.is(a.connections.size, 0)
})

test('peers: inbound from a key outside the set is refused', async (t) => {
  const testnet = await makeTestnet(t)
  const dc = await makeDHT(t, testnet)
  const logC = dials(dc)
  const a = await makePeers(t, testnet)
  const outsider = await makePeers(t, testnet, { dht: dc })

  outsider.add(a.keyPair.publicKey)
  await waitFor(() => logC.length >= 1 && logC[0].closed)
  t.absent(logC[0].opened, 'refused before the connection opened')
  t.is(a.connections.size, 0)

  a.add(outsider.keyPair.publicKey)
  await waitFor(() => joined(a, outsider))
  t.pass('let in once it is in the set')
})

test('peers: a remove that lands during the handshake leaves no connection', async (t) => {
  const testnet = await makeTestnet(t)
  const da = await makeDHT(t, testnet)
  const db = await makeDHT(t, testnet)
  const kb = HyperDHT.keyPair()
  let a = null
  // the remove lands once the firewall let the key in
  const createServer = da.createServer.bind(da)
  da.createServer = (opts, onconnection) =>
    createServer(
      {
        ...opts,
        firewall(key, ...rest) {
          const refused = opts.firewall(key, ...rest)
          if (!refused && b4a.equals(key, kb.publicKey)) queueMicrotask(() => a.remove(key))
          return refused
        }
      },
      onconnection
    )
  a = await makePeers(t, testnet, { dht: da })
  const exposed = []
  a.on('connection', (stream) => exposed.push(stream))

  a.add(kb.publicKey)
  const dial = hello(db, kb, a.keyPair.publicKey, Date.now())
  await waitFor(() => dial.closed || exposed.length)
  t.is(exposed.length, 0, 'never exposed')
  t.is(a.connections.size, 0)
})

test('peers: a hello with timestamp 0 is refused', async (t) => {
  const testnet = await makeTestnet(t)
  const dc = await makeDHT(t, testnet)
  const kc = HyperDHT.keyPair()
  const a = await makePeers(t, testnet)
  const exposed = []
  a.on('connection', (stream) => exposed.push(stream))

  a.add(kc.publicKey)
  const dial = hello(dc, kc, a.keyPair.publicKey, 0)
  await waitFor(() => dial.closed || exposed.length)
  t.is(exposed.length, 0, 'never exposed')
})

test('peers: suspend drops every connection, keeps the keys and dials again on resume', async (t) => {
  const testnet = await makeTestnet(t)
  const da = await makeDHT(t, testnet)
  const db = await makeDHT(t, testnet)
  const logA = dials(da)
  const logB = dials(db)
  const a = await makePeers(t, testnet, { dht: da })
  const b = await makePeers(t, testnet, { dht: db })
  await connect(a, b)

  await a.suspend()
  t.is(a.connections.size, 0, 'dropped')
  t.is(a.keys.size, 1, 'kept the keys')
  await waitFor(() => b.connections.size === 0)
  const tried = logB.length
  await waitFor(() => logB.length > tried && logB.at(-1).closed)
  t.is(a.connections.size, 0, 'nothing let in while suspended')
  const dialed = logA.length
  a.add(HyperDHT.keyPair().publicKey)
  t.is(logA.length, dialed, 'nothing dialed while suspended')

  await a.resume()
  t.is(logA.length, dialed + 2, 'both keys dialed at once')
  await waitFor(() => joined(a, b))
  t.pass('connected again')
})

test('peers: a network change dials a waiting device at once', async (t) => {
  const testnet = await makeTestnet(t)
  const da = await makeDHT(t, testnet)
  const logA = dials(da)
  const a = await makePeers(t, testnet, { dht: da })

  const key = HyperDHT.keyPair().publicKey
  a.add(key)
  await waitFor(() => logA.length === 1 && logA[0].closed)
  a.add(key)
  t.is(logA.length, 1, 'adding it again waits out the backoff')
  da.emit('network-update')
  t.is(logA.length, 2, 'a network change does not')
})

test('peers: a retry that comes due while connected does not dial', async (t) => {
  const testnet = await makeTestnet(t)
  const da = await makeDHT(t, testnet)
  const connectDirect = da.connect.bind(da)
  let fail = true
  da.connect = (key, opts = {}) => {
    const stream = connectDirect(key, opts)
    if (fail && opts.keyPair) {
      fail = false
      queueMicrotask(() => stream.destroy())
    }
    return stream
  }
  const logA = dials(da)
  const a = await makePeers(t, testnet, { dht: da })
  const b = await makePeers(t, testnet)

  a.add(b.keyPair.publicKey)
  await waitFor(() => logA[0]?.closed)
  b.add(a.keyPair.publicKey)
  const [x] = await waitFor(() => joined(a, b))
  const peer = a._peers.get(hex(b.keyPair.publicKey))
  await waitFor(() => peer.timer === null)
  t.is(logA.length, 1, 'the retry did not dial')
  t.is(a.connections.get(hex(b.keyPair.publicKey)), x, 'the same connection')
})

test('peers: a holepunch error sends the next dial through the relay', async (t) => {
  const testnet = await makeTestnet(t)
  const da = await makeDHT(t, testnet)
  const connectDirect = da.connect.bind(da)
  da.connect = (key, opts) => {
    const stream = connectDirect(key, opts)
    const err = new Error('cannot holepunch')
    err.code = 'CANNOT_HOLEPUNCH'
    queueMicrotask(() => stream.destroy(err))
    return stream
  }
  const logA = dials(da)
  const relays = [HyperDHT.keyPair().publicKey]
  const a = await makePeers(t, testnet, { dht: da, relayThrough: relays })

  a.add(HyperDHT.keyPair().publicKey)
  await waitFor(() => logA.length >= 2)
  t.is(logA[0].relay, null, 'the first dial is direct')
  t.alike(logA[1].relay, relays, 'the next goes through the relay')
  t.ok(logA[1].at - logA[0].closed < 1000, 'on the shortest backoff')
})

test('peers: after 3 failed dials the next goes through the relay', async (t) => {
  const testnet = await makeTestnet(t)
  const da = await makeDHT(t, testnet)
  const logA = dials(da)
  const relays = [HyperDHT.keyPair().publicKey]
  const a = await makePeers(t, testnet, { dht: da, relayThrough: relays })

  // nobody holds the key: each dial fails at once, long before 8 s are up
  a.add(HyperDHT.keyPair().publicKey)
  await waitFor(() => logA.length === 4)
  t.alike(
    logA.map((d) => d.relay),
    [null, null, null, relays]
  )
  t.ok(logA[3].at - logA[0].at < 8000, 'before the 8 s')
})

test('peers: behind a randomizing NAT the first dial goes through the relay', async (t) => {
  const testnet = await makeTestnet(t)
  const da = await makeDHT(t, testnet)
  Object.defineProperty(da, 'randomized', { value: true })
  const logA = dials(da)
  const relays = [HyperDHT.keyPair().publicKey]
  const a = await makePeers(t, testnet, { dht: da, relayThrough: relays })

  a.add(HyperDHT.keyPair().publicKey)
  t.alike(logA[0].relay, relays)
})

test('peers: a silent connection does not reset the retry count, so the relay comes', async (t) => {
  const testnet = await makeTestnet(t)
  const da = await makeDHT(t, testnet)
  const logA = dials(da)
  const relays = [HyperDHT.keyPair().publicKey]
  const a = await makePeers(t, testnet, { dht: da, relayThrough: relays })
  // it accepts the connection and never says hello
  const silent = HyperDHT.keyPair()
  const ds = await makeDHT(t, testnet)
  const server = ds.createServer((stream) => stream.on('error', () => {}))
  await server.listen(silent)
  t.teardown(() => server.close(), { order: 0 })

  a.add(silent.publicKey)
  await waitFor(() => logA.some((d) => d.relay), { timeout: 30000 })
  const relayed = logA.findIndex((d) => d.relay)
  const before = logA.slice(0, relayed)
  t.ok(before.length >= 2, `${before.length} direct dials first`)
  t.ok(
    before.every((d) => d.opened),
    'each opened and carried nothing'
  )
  const gaps = before.slice(1).map((d, i) => d.at - before[i].closed)
  t.ok(
    gaps.every((gap, i) => gap >= [500, 1000, 2000][i]),
    `backoffs grew: ${gaps.join(', ')} ms`
  )
})

test('peers: 5 s up clears the relay flag, a shorter connection keeps it', async (t) => {
  const testnet = await makeTestnet(t)
  const relay = await makeRelay(t, testnet)
  const da = await makeDHT(t, testnet)
  const db = await makeDHT(t, testnet)
  deaf(db)
  const connectDirect = da.connect.bind(da)
  let fail = true
  da.connect = (key, opts = {}) => {
    const stream = connectDirect(key, opts)
    if (fail && opts.keyPair) {
      fail = false
      const err = new Error('cannot holepunch')
      err.code = 'CANNOT_HOLEPUNCH'
      queueMicrotask(() => stream.destroy(err))
    }
    return stream
  }
  const logA = dials(da)
  const relays = [relay.publicKey]
  const a = await makePeers(t, testnet, { dht: da, relayThrough: relays })
  const b = await makePeers(t, testnet, { dht: db })
  const [first] = await connect(a, b)
  t.is(logA[0].relay, null, 'the first dial is direct')
  t.alike(logA.at(-1).relay, relays, 'the one that connected went through the relay')

  let dialed = logA.length
  first.destroy()
  const [second] = await waitFor(() => {
    const pair = joined(a, b)
    return pair && pair[0] !== first && pair
  })
  t.alike(logA[dialed].relay, relays, 'after a short connection it still relays')

  // 5 s of packets: the last one before the cut can be a keepalive and a tick old
  const up = Date.now()
  await waitFor(() => Date.now() - up >= 7000, { timeout: 9000 })
  dialed = logA.length
  second.destroy()
  await waitFor(() => logA.length > dialed)
  t.is(logA[dialed].relay, null, 'after 5 s up it dials direct again')
})

test('peers: a later instance reuses the key pair, a closed one refuses keys', async (t) => {
  const testnet = await makeTestnet(t)
  const da = await makeDHT(t, testnet)
  const keyPair = HyperDHT.keyPair()
  const a = new Peers({ dht: da, keyPair })
  await a.ready()
  const b = await makePeers(t, testnet)
  await connect(a, b)

  await a.close()
  await waitFor(() => b.connections.size === 0)
  t.exception(() => a.add(b.keyPair.publicKey), /CLOSED/)

  const again = await makePeers(t, testnet, { dht: da, keyPair })
  again.add(b.keyPair.publicKey)
  await waitFor(() => joined(again, b))
  t.pass('the same key pair connects again')
})

// a device whose own listen waits until the returned function is called: an announce takes seconds on a real network
function gate(dht) {
  let open = null
  const opened = new Promise((resolve) => (open = resolve))
  const createServer = dht.createServer.bind(dht)
  dht.createServer = (...args) => {
    const server = createServer(...args)
    const listen = server.listen.bind(server)
    server.listen = async (keyPair) => {
      await opened
      return listen(keyPair)
    }
    return server
  }
  return open
}

test('peers: a key is dialed at once, while this device still announces itself', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  const db = await makeDHT(t, testnet)
  const listen = gate(db)
  const keyPair = HyperDHT.keyPair()
  const b = new Peers({ dht: db, keyPair })
  t.teardown(() => b.close(), { order: 0 })
  a.add(keyPair.publicKey)
  b.add(a.keyPair.publicKey)
  const ready = b.ready()
  await waitFor(() => a.connections.size === 1 && b.connections.size === 1)
  t.absent(b.opened, 'connected to a device that listens, before its own announce is done')
  listen()
  await ready
  t.ok(b.opened, 'and open once it is')
  t.is(b.connections.size, 1, 'on the same connection')
})

test('peers: nothing dials before ready, and a failed ready leaves nothing running: what it dialed closes', async (t) => {
  const testnet = await makeTestnet(t)
  const da = await makeDHT(t, testnet)
  const logA = dials(da)
  const keyPair = HyperDHT.keyPair()
  await makePeers(t, testnet, { dht: da, keyPair })
  const b = await makePeers(t, testnet)
  b.add(keyPair.publicKey)

  // the key pair still listens on this DHT
  const second = new Peers({ dht: da, keyPair })
  second.set([b.keyPair.publicKey, HyperDHT.keyPair().publicKey])
  t.is(logA.length, 0, 'nothing dialed before ready')
  await t.exception(second.ready())
  await second.close()
  t.ok(
    logA.every((d) => d.closed),
    'what it dialed beside its listen closed with it'
  )

  const destroyed = await makeDHT(t, testnet)
  const logD = dials(destroyed)
  await destroyed.destroy()
  const third = new Peers({ dht: destroyed, keyPair: HyperDHT.keyPair() })
  third.add(b.keyPair.publicKey)
  await t.exception(third.ready())
  await third.close()
  t.ok(
    logD.every((d) => d.closed),
    'on a destroyed DHT too'
  )
  t.is(third._peers.get(hex(b.keyPair.publicKey)).timer, null, 'and no retry waits')

  // a key added before ready is dialed once it is: the other end here never dials
  const dq = await makeDHT(t, testnet)
  deaf(dq)
  const quiet = await makePeers(t, testnet, { dht: dq })
  const early = new Peers({ dht: await makeDHT(t, testnet), keyPair: HyperDHT.keyPair() })
  t.teardown(() => early.close(), { order: 0 })
  early.add(quiet.keyPair.publicKey)
  quiet.add(early.keyPair.publicKey)
  await early.ready()
  await waitFor(() => joined(early, quiet))
  t.pass('dialed once ready')
})

test('peers: two live instances of one key pair: the others stay on one of them', async (t) => {
  const testnet = await makeTestnet(t)
  const shared = HyperDHT.keyPair()
  const d1 = await makeDHT(t, testnet)
  const d2 = await makeDHT(t, testnet)
  const logs = [dials(d1), dials(d2)]
  const a = await makePeers(t, testnet)
  const twins = [
    await makePeers(t, testnet, { dht: d1, keyPair: shared }),
    await makePeers(t, testnet, { dht: d2, keyPair: shared })
  ]
  const events = []
  a.on('connection', () => events.push('connection'))
  a.on('disconnection', () => events.push('disconnection'))
  a.add(shared.publicKey)
  for (const twin of twins) twin.add(a.keyPair.publicKey)
  const held = await waitFor(() => {
    const stream = a.connections.get(hex(shared.publicKey))
    const ends = twins.map((twin) => twin.connections.get(hex(a.keyPair.publicKey)))
    const live = ends.filter((end) => end && b4a.equals(end.handshakeHash, stream?.handshakeHash))
    return live.length === 1 && ends.filter(Boolean).length === 1 && stream
  })
  const loser = twins.findIndex((twin) => twin.connections.size === 0)
  const seen = events.length
  const tried = logs[loser].length
  // the other instance keeps dialing and is turned away, again and again
  await waitFor(
    () => logs[loser].length >= tried + 3 && logs[loser].slice(tried).every((d) => d.closed),
    { timeout: 20000 }
  )
  t.is(events.length, seen, 'no connection came or went meanwhile')
  t.is(a.connections.get(hex(shared.publicKey)), held, 'the same one held')
})

test('peers: a link that goes silent after 2.5 s of packets, again and again, reaches the relay', async (t) => {
  const testnet = await makeTestnet(t)
  const da = await makeDHT(t, testnet)
  const logA = dials(da)
  const relays = [HyperDHT.keyPair().publicKey]
  const a = await makePeers(t, testnet, { dht: da, relayThrough: relays })
  const remote = spawnDevice(t, testnet, a.keyPair.publicKey, 'deaf')
  await remote.ready
  let next = new Promise((resolve) => a.once('connection', resolve))
  a.add(remote.key)
  let cut = 0
  for (let i = 0; i < 3; i++) {
    const stream = await next
    const up = Date.now()
    await waitFor(() => Date.now() - up >= 2500, { timeout: 4000 })
    remote.signal('SIGSTOP')
    await waitFor(() => stream.destroyed, { timeout: 8000 })
    cut = Date.now()
    next = new Promise((resolve) => a.once('connection', resolve))
    remote.signal('SIGCONT')
  }
  await waitFor(() => logA.some((d) => d.at > cut), { timeout: 10000 })
  const before = logA.filter((d) => d.at < cut)
  t.ok(
    before.every((d) => d.relay === null),
    `the ${before.length} dials before the third cut went direct`
  )
  t.alike(logA.find((d) => d.at > cut).relay, relays, 'the one after it through the relay')
})

test('peers: of a suspend and a resume in one tick, the last wins', async (t) => {
  const testnet = await makeTestnet(t)
  const da = await makeDHT(t, testnet)
  const logA = dials(da)
  const a = await makePeers(t, testnet, { dht: da })
  const b = await makePeers(t, testnet)
  await connect(a, b)

  await Promise.all([a.resume(), a.suspend()])
  t.ok(a.suspended, 'suspended')
  t.is(a.connections.size, 0)
  const dialed = logA.length

  await Promise.all([a.suspend(), a.resume()])
  t.absent(a.suspended, 'resumed')
  t.ok(logA.length > dialed, 'and dialing')
  await waitFor(() => joined(a, b))
})

test('peers: connecting holds while a dial is out, gone says once none is left', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  const key = HyperDHT.keyPair().publicKey
  const gone = []
  a.on('gone', (id) => gone.push(id))
  a.add(key)
  t.ok(a.connecting(key), 'a dial is out')
  await waitFor(() => gone.length === 1)
  t.alike(gone, [hex(key)])
  t.absent(a.connecting(key))
})

// ─── the local bridge ─────────────────────────────────────────────────────

test('bridge: two bridges on one connection keep their media and signals apart', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  const b = await makePeers(t, testnet)
  const [sa, sb] = await connect(a, b)
  const xa = bridge(t, sa, 'x', a.dht.udx)
  const ya = bridge(t, sa, 'y', a.dht.udx)
  const xb = bridge(t, sb, 'x', b.dht.udx)
  const yb = bridge(t, sb, 'y', b.dht.udx)
  await waitFor(() => xa.opened && ya.opened && xb.opened && yb.opened)
  t.unlike(xa.alias, ya.alias, 'one alias each')

  const apps = [xa, ya, xb, yb].map(() => app(t, a.dht.udx))
  const [axa, aya, axb, ayb] = apps
  axb.send('x from b', xb.port)
  ayb.send('y from b', yb.port)
  axa.send('x from a', xa.port)
  aya.send('y from a', ya.port)
  await waitFor(() => apps.every((x) => x.got.length > 0))
  t.alike(axa.texts(), ['x from b'])
  t.alike(aya.texts(), ['y from b'])
  t.alike(axb.texts(), ['x from a'])
  t.alike(ayb.texts(), ['y from a'])

  const signals = { x: [], y: [] }
  xb.on('signal', (data) => signals.x.push(data))
  yb.on('signal', (data) => signals.y.push(data))
  xa.signal(offer('to x'))
  ya.signal(offer('to y'))
  await waitFor(() => signals.x.length && signals.y.length)
  t.alike(signals, { x: [offer('to x')], y: [offer('to y')] })

  await ya.close()
  await waitFor(() => yb.closed)
  axa.send('x again', xa.port)
  await waitFor(() => axb.got.length === 2)
  t.alike(axb.texts(), ['x from a', 'x again'], 'the other bridge still carries')
})

test('bridge: a second bridge with one id on one connection is refused', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  const b = await makePeers(t, testnet)
  const [sa] = await connect(a, b)
  const id = b4a.from('x')
  const x = new Bridge({ stream: sa, id, udx: a.dht.udx })
  id.fill(0)
  t.is(b4a.toString(x.id), 'x')
  t.exception(() => new Bridge({ stream: sa, id: b4a.from('x'), udx: a.dht.udx }), /CONFLICT/)

  sa.destroy()
  await waitFor(() => x.closed)
  t.absent(x.opened, 'one that never opened closes with its connection')
})

test('bridge: a connection carries at most 256 bridges', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  const b = await makePeers(t, testnet)
  const [sa] = await connect(a, b)
  const aliases = new Set()
  for (let i = 0; i < 256; i++) aliases.add(bridge(t, sa, `call ${i}`, a.dht.udx).alias)
  t.is(aliases.size, 256, 'each its own alias')
  t.exception(
    () => new Bridge({ stream: sa, id: b4a.from('one more'), udx: a.dht.udx }),
    /CONFLICT/
  )
})

test('bridge: a signal of no known type, or over 64 KiB, from the other end closes the bridge; one that does not decode, the connection', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  const b = await makePeers(t, testnet)
  const [sa, sb] = await connect(a, b)
  const Signal = getEncoding('@cero/call-signal')
  const xa = bridge(t, sa, 'x', a.dht.udx)
  const x = rogue(sb, 'x')
  await waitFor(() => xa.opened)
  x.messages[0].send(c.encode(Signal, { type: 7, sdp: '' }))
  await waitFor(() => xa.closed)
  t.pass('closed for a type it does not know')

  const ya = bridge(t, sa, 'y', a.dht.udx)
  const y = rogue(sb, 'y')
  await waitFor(() => ya.opened)
  y.messages[0].send(c.encode(Signal, { type: 0, sdp: 'y'.repeat(70000) }))
  await waitFor(() => ya.closed)
  t.pass('closed for one too big')
  t.ok(joined(a, b), 'the connection stays')

  const za = bridge(t, sa, 'z', a.dht.udx)
  const z = rogue(sb, 'z')
  await waitFor(() => za.opened)
  z.messages[0].send(b4a.alloc(0))
  await waitFor(() => za.closed && sa.destroyed)
  t.pass('the connection ends for one that does not decode, and nothing is thrown')
})

test('bridge: a second open for one id from the other end is turned down', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  const b = await makePeers(t, testnet)
  const [sa, sb] = await connect(a, b)
  const xa = bridge(t, sa, 'x', a.dht.udx)
  const xb = bridge(t, sb, 'x', b.dht.udx)
  await waitFor(() => xa.opened && xb.opened)

  const second = rogue(sb, 'x')
  await waitFor(() => second.closed)
  t.absent(xa.closed, 'the bridge stays')
  const got = []
  xb.on('signal', (data) => got.push(data))
  xa.signal(offer('still'))
  await waitFor(() => got.length === 1)
  t.alike(got, [offer('still')])
})

test('bridge: a signal that is no offer or answer, or over 64 KiB, throws at the call', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  const b = await makePeers(t, testnet)
  const [sa, sb] = await connect(a, b)
  const xa = bridge(t, sa, 'x', a.dht.udx)
  for (const data of [
    undefined,
    null,
    'offer',
    { type: 'candidate', sdp: '' },
    { type: 'offer' },
    { type: 'offer', sdp: 7 },
    offer('x'.repeat(70000))
  ]) {
    t.exception(() => xa.signal(data), /INVALID/)
  }

  const got = []
  const xb = bridge(t, sb, 'x', b.dht.udx)
  xb.on('signal', (data) => got.push(data))
  xa.signal(answer('ok'))
  await waitFor(() => got.length === 1)
  t.alike(got, [answer('ok')], 'nothing else was kept')

  const { call } = await makeCall(t, testnet)
  t.exception(
    () => call.signal(HyperDHT.keyPair().publicKey, { type: 'rollback', sdp: '' }),
    /INVALID/,
    'nor with no connection'
  )
})

test('bridge: a datagram with a wrong marker, or with none, is dropped', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  const b = await makePeers(t, testnet)
  const [sa, sb] = await connect(a, b)
  const xa = bridge(t, sa, 'x', a.dht.udx)
  const xb = bridge(t, sb, 'x', b.dht.udx)
  await waitFor(() => xa.opened && xb.opened)
  const local = app(t, a.dht.udx)
  const remote = app(t, b.dht.udx)
  remote.send('here', xb.port)
  await waitFor(() => xb.sender === remote.port)

  sa.rawStream.trySend(b4a.concat([b4a.from([xa.alias, 0]), b4a.from('wrong')]))
  sa.rawStream.trySend(b4a.from([xa.alias]))
  local.send('right', xa.port)
  await waitFor(() => remote.got.length > 0)
  t.alike(remote.texts(), ['right'])
})

test('bridge: a datagram from another host is dropped', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  const b = await makePeers(t, testnet)
  const [sa, sb] = await connect(a, b)
  const xa = bridge(t, sa, 'x', a.dht.udx)
  const xb = bridge(t, sb, 'x', b.dht.udx)
  await waitFor(() => xa.opened && xb.opened)
  const lan = a.dht.udx.networkInterfaces().find((i) => i.family === 4 && !i.internal)
  t.ok(lan, `sending from ${lan?.host}`)
  const outside = app(t, a.dht.udx, lan.host)
  const local = app(t, a.dht.udx)
  const remote = app(t, b.dht.udx)
  remote.send('here', xb.port)
  await waitFor(() => xb.sender === remote.port)

  outside.send('outside', xa.port)
  local.send('local', xa.port)
  await waitFor(() => remote.got.length > 0)
  t.alike(remote.texts(), ['local'])
  t.is(xa.sender, local.port, 'the sender is the local app')
})

test('bridge: media goes back to the local port that sent last', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  const b = await makePeers(t, testnet)
  const [sa, sb] = await connect(a, b)
  const xa = bridge(t, sa, 'x', a.dht.udx)
  const xb = bridge(t, sb, 'x', b.dht.udx)
  await waitFor(() => xa.opened && xb.opened)
  const local = app(t, a.dht.udx)
  const other = app(t, a.dht.udx)
  const remote = app(t, b.dht.udx)
  remote.send('here', xb.port)
  await waitFor(() => xb.sender === remote.port)

  // an app's connection, then the one it made over: each sends from its own port
  other.send('first', xa.port)
  await waitFor(() => other.got.length === 1)
  t.alike(other.texts(), ['here'], 'what waited goes to the first that sends')
  local.send('second', xa.port)
  await waitFor(() => remote.got.length === 2)
  t.alike(remote.texts(), ['first', 'second'], 'both are heard')
  remote.send('back', xb.port)
  await waitFor(() => local.got.length === 1)
  t.alike(local.texts(), ['back'], 'and the answer goes to the one that sent last')
  t.alike(other.texts(), ['here'], 'and none to the one before')
})

test('bridge: signals arrive in order, the ones sent before the channel opened too, the newest 32', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  const b = await makePeers(t, testnet)
  const [sa, sb] = await connect(a, b)
  const xa = bridge(t, sa, 'x', a.dht.udx)
  for (let i = 0; i < 40; i++) xa.signal(offer(String(i)))

  const got = []
  const xb = bridge(t, sb, 'x', b.dht.udx)
  xb.on('signal', ({ sdp }) => got.push(Number(sdp)))
  await waitFor(() => xa.opened)
  xa.signal(offer('40'))
  await waitFor(() => got.at(-1) === 40)
  t.alike(
    got,
    Array.from({ length: 33 }, (_, i) => i + 8),
    'the newest 32 kept, in order'
  )

  const back = []
  xa.on('signal', (data) => back.push(data))
  for (const data of [offer('a'), answer('b')]) xb.signal(data)
  await waitFor(() => back.length === 2)
  t.alike(back, [offer('a'), answer('b')])
})

test('bridge: media waits for the channel and for a local sender, the newest 64', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  const b = await makePeers(t, testnet)
  const [sa, sb] = await connect(a, b)
  const xa = bridge(t, sa, 'x', a.dht.udx)
  const local = app(t, a.dht.udx)
  local.send('early', xa.port)
  await waitFor(() => xa.sender === local.port)

  const xb = bridge(t, sb, 'x', b.dht.udx)
  await waitFor(() => xa.opened && xb.opened)
  await waitFor(() => xb._in.length === 1)
  t.is(b4a.toString(xb._in[0]), 'early', 'the one sent before the open went once it opened')
  for (let i = 0; i < 70; i++) local.send(`m${i}`, xa.port)
  await waitFor(() => b4a.toString(xb._in.at(-1)) === 'm69')

  const remote = app(t, b.dht.udx)
  remote.send('here', xb.port)
  await waitFor(() => remote.got.length === 64)
  t.alike(
    remote.texts(),
    Array.from({ length: 64 }, (_, i) => `m${i + 6}`),
    'the newest 64, in order'
  )
  t.ok(
    remote.got.every((m) => m.port === xb.port),
    "from b's port"
  )
  t.ok(!remote.texts().includes('early'), 'the early one was among the oldest')
})

// ─── one call ─────────────────────────────────────────────────────────────

test('call: a datagram sent to a port arrives from the other port, and back', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makeCall(t, testnet)
  const b = await makeCall(t, testnet)
  a.call.set([b.key])
  b.call.set([a.key])
  const pa = await waitFor(() => a.call.peers.get(hex(b.key)))
  const pb = await waitFor(() => b.call.peers.get(hex(a.key)))

  const appA = app(t, a.dht.udx)
  const appB = app(t, b.dht.udx)
  appB.send('hi', pb)
  appA.send('ping', pa)
  await waitFor(() => appA.got.length && appB.got.length)
  t.alike(appB.got, [{ text: 'ping', port: pb }], "a's datagram, from b's port")
  t.alike(appA.got, [{ text: 'hi', port: pa }], "b's datagram, from a's port")

  const signals = []
  b.call.on('signal', (key, data) => signals.push([key, data]))
  a.call.signal(b.key, offer('first'))
  a.call.signal(hex(b.key), answer('again'))
  await waitFor(() => signals.length === 2)
  t.alike(signals, [
    [hex(a.key), offer('first')],
    [hex(a.key), answer('again')]
  ])
})

test('call: a level goes to every device on the call, and to one that connects later', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makeCall(t, testnet)
  const b = await makeCall(t, testnet)
  const c = await makeCall(t, testnet)
  const heard = { b: [], c: [] }
  b.call.on('level', (key, level) => heard.b.push([key, level]))
  c.call.on('level', (key, level) => heard.c.push([key, level]))
  a.call.set([b.key])
  b.call.set([a.key])
  await waitFor(() => a.call.peers.size === 1 && b.call.peers.size === 1)
  a.call.level(2)
  await waitFor(() => heard.b.length === 1)
  t.alike(heard.b, [[hex(a.key), 2]], 'to the device it holds')
  a.call.set([b.key, c.key])
  c.call.set([a.key])
  await waitFor(() => heard.c.length === 1)
  t.alike(heard.c, [[hex(a.key), 2]], 'and to one that connects later, at once')
})

test('bridge: a channel of two messages, as the previous release opens it, ignores a level and goes on', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeers(t, testnet)
  const b = await makePeers(t, testnet)
  const [sa, sb] = await connect(a, b)
  const xa = bridge(t, sa, 'x', a.dht.udx)
  const old = rogue(sb, 'x')
  const got = []
  old.messages[0].onmessage = (data) => got.push(data)
  await waitFor(() => xa.opened)
  xa.level(3)
  xa.signal(offer('after'))
  await waitFor(() => got.length === 1)
  t.ok(got[0].length > 0, 'the signal after it arrives')
  t.absent(xa.closed || old.closed, 'and both ends stay open')
  t.ok(joined(a, b), 'on the same connection')
})

test('call: a late listener learns of the peers already open', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makeCall(t, testnet)
  const b = await makeCall(t, testnet)
  a.call.set([b.key])
  b.call.set([a.key])
  const port = await waitFor(() => a.call.peers.get(hex(b.key)))

  const seen = []
  a.call.on('peer', (key, port) => seen.push([key, port]))
  await waitFor(() => seen.length > 0)
  t.alike(seen, [[hex(b.key), port]])
})

test('call: a removed device closes, a closed call drops every peer', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makeCall(t, testnet)
  const b = await makeCall(t, testnet)
  const c = await makeCall(t, testnet)
  a.call.set([b.key, c.key])
  b.call.set([a.key])
  c.call.set([a.key])
  await waitFor(() => a.call.peers.size === 2)

  const closed = []
  a.call.on('peer-close', (key) => closed.push(key))
  a.call.set([c.key])
  await waitFor(() => closed.length === 1)
  t.alike(closed, [hex(b.key)])
  t.alike([...a.call.peers.keys()], [hex(c.key)])

  const port = a.call.peers.get(hex(c.key))
  await a.call.close()
  t.alike(closed, [hex(b.key), hex(c.key)])
  t.is(a.call.peers.size, 0)
  const socket = a.dht.udx.createSocket()
  t.execution(() => socket.bind(port, HOST), 'its port is free once close resolves')
  await socket.close()
})

// stand-ins for two connections to one device, as after a reconnect
test('call: the port and signals follow the newest open connection', async (t) => {
  const testnet = await makeTestnet(t)
  const { call } = await makeCall(t, testnet)
  const key = hex(HyperDHT.keyPair().publicKey)
  const events = []
  call.on('peer', (key, port) => events.push(['peer', port]))
  call.on('peer-close', () => events.push(['peer-close']))
  const stub = (port) => {
    const bridge = { port, opened: false, signals: [] }
    bridge.signal = (data) => bridge.signals.push(data)
    return bridge
  }
  const old = stub(5001)
  const fresh = stub(5002)

  call._bridges.set(old, key)
  old.opened = true
  call._announce(key)
  call._bridges.set(fresh, key)
  call._announce(key)
  t.alike(events, [['peer', 5001]], 'a connection still opening changes nothing')
  fresh.opened = true
  call._announce(key)
  t.alike(events[1], ['peer', 5002], 'the newer takes over once open')

  call.signal(key, offer('new'))
  t.alike(fresh.signals, [offer('new')], 'signals go to the newer')
  t.alike(old.signals, [])
  const heard = []
  call.on('signal', (key, data) => heard.push(data))
  call._heard(old, key, answer('late'))
  call._heard(fresh, key, answer('live'))
  t.alike(
    heard,
    [answer('live')],
    'and are heard from it alone: one late on the one before is dropped'
  )

  call._bridges.delete(old)
  call._announce(key)
  t.is(events.length, 2, 'the older closing says nothing')
  call._bridges.delete(fresh)
  call._announce(key)
  t.alike(events[2], ['peer-close'], 'the last one closing does')
})

test('call: a device that never opened a bridge is never reported', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makeCall(t, testnet)
  const other = await makePeers(t, testnet)
  const events = []
  a.call.on('peer', () => events.push('peer'))
  a.call.on('peer-close', () => events.push('peer-close'))

  a.call.set([other.keyPair.publicKey])
  other.add(a.key)
  await waitFor(() => a.call.connections.size === 1)
  other.remove(a.key)
  await waitFor(() => a.call.connections.size === 0 && a.call._bridges.size === 0)
  t.alike(events, [])
})

test('call: a device that crashes and comes back is reached again within seconds, on the new connection', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makeCall(t, testnet)
  const first = spawnDevice(t, testnet, a.key, 'call')
  await first.ready
  a.call.set([first.key])
  const port = await waitFor(() => a.call.peers.get(hex(first.key)), { timeout: 15000 })

  // gone without a word, then back in a new process under the same key
  first.signal('SIGKILL')
  const killed = Date.now()
  const again = await makeCall(t, testnet, { keyPair: HyperDHT.keyPair(first.seed) })
  again.call.set([a.key])
  const moved = await waitFor(
    () => {
      const now = a.call.peers.get(hex(first.key))
      return now && now !== port && again.call.peers.get(hex(a.key)) && now
    },
    { timeout: 15000 }
  )
  const ms = Date.now() - killed
  t.ok(ms < 8000, `back in ${ms} ms: the old connection's 3 s of silence, then a retry`)

  const signals = []
  again.call.on('signal', (key, data) => signals.push(data))
  a.call.signal(first.key, offer('to the new one'))
  await waitFor(() => signals.length === 1)
  t.alike(signals, [offer('to the new one')])

  const appA = app(t, a.dht.udx)
  const appB = app(t, again.dht.udx)
  appB.send('back', again.call.peers.get(hex(a.key)))
  appA.send('there', moved)
  await waitFor(() => appA.got.length && appB.got.length)
  t.alike(appB.texts(), ['there'])
  t.alike(appA.got, [{ text: 'back', port: moved }])
})

// stand-ins for a bridge that closed while another connection to the device opens
test('call: peer-close waits while a connection to the device is opening', async (t) => {
  const testnet = await makeTestnet(t)
  const { call } = await makeCall(t, testnet)
  const key = hex(HyperDHT.keyPair().publicKey)
  let opening = true
  call._peers.connecting = () => opening
  const events = []
  call.on('peer', (key, port) => events.push(['peer', port]))
  call.on('peer-close', () => events.push(['peer-close']))

  const bridge = { port: 5001, opened: true }
  call._bridges.set(bridge, key)
  call._announce(key)
  call._bridges.delete(bridge)
  call._announce(key)
  t.alike(events, [['peer', 5001]], 'nothing while another connection opens')
  opening = false
  call._peers.emit('gone', key)
  t.alike(events, [['peer', 5001], ['peer-close']], 'peer-close once none is left')
})

test('call: suspend closes the peers, resume brings them back', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makeCall(t, testnet)
  const b = await makeCall(t, testnet)
  a.call.set([b.key])
  b.call.set([a.key])
  await waitFor(() => a.call.peers.size === 1)

  await a.call.suspend()
  t.is(a.call.peers.size, 0, 'no peer while suspended')
  await a.call.resume()
  await waitFor(() => a.call.peers.size === 1 && b.call.peers.size === 1)
  t.pass('back')
})

test('call: close frees every socket and timer, so the process exits', async (t) => {
  const testnet = await makeTestnet(t)
  const child = spawn(process.execPath, [CLOSE, JSON.stringify(testnet.bootstrap)], {
    stdio: ['ignore', 'pipe', 'inherit']
  })
  t.teardown(() => child.kill(), { order: 0 })
  let closed = 0
  let exited = 0
  child.stdout.on('data', (data) => b4a.toString(data).includes('closed') && (closed = Date.now()))
  child.on('exit', () => (exited = Date.now()))
  await waitFor(() => exited, { timeout: 30000 })
  t.ok(closed, 'closed')
  // hyperdht holds a process 500 ms from the moment a server listens, long before the close
  t.ok(exited - closed < 650, `exited ${exited - closed} ms after close`)
})

// ─── through a relay ──────────────────────────────────────────────────────

test('call: media and signals pass through a blind relay when the devices cannot connect directly', async (t) => {
  const testnet = await makeTestnet(t)
  const relay = await makeRelay(t, testnet)
  const da = await makeUnreachableDHT(t, testnet)
  const db = await makeUnreachableDHT(t, testnet)
  const logA = dials(da)
  const logB = dials(db)
  const relayThrough = [relay.publicKey]
  const a = await makeCall(t, testnet, { dht: da, relayThrough })
  const b = await makeCall(t, testnet, { dht: db, relayThrough })

  a.call.set([b.key])
  b.call.set([a.key])
  const pa = await waitFor(() => a.call.peers.get(hex(b.key)), { timeout: 30000 })
  const pb = await waitFor(() => b.call.peers.get(hex(a.key)), { timeout: 30000 })
  t.is(logA[0].relay, null, "a's first dial is direct")
  t.is(logB[0].relay, null, "b's too")
  t.ok(
    logA[0].closed && logB[0].closed && !logA[0].opened && !logB[0].opened,
    'and neither connects'
  )
  t.ok(
    [...logA, ...logB].some((d) => d.relay && d.opened),
    'a later one through the relay does'
  )
  const sa = a.call.connections.get(hex(b.key))
  const sb = b.call.connections.get(hex(a.key))
  t.is(sa.rawStream.remotePort, relay.port, "a's end of the connection is the relay")
  t.is(sb.rawStream.remotePort, relay.port, "b's end too")
  t.ok(relay.stats.pairings.matched > 0, 'the relay paired them')

  const appA = app(t, a.dht.udx)
  const appB = app(t, b.dht.udx)
  appB.send('hi', pb)
  appA.send('ping', pa)
  await waitFor(() => appA.got.length && appB.got.length)
  t.alike(appB.got, [{ text: 'ping', port: pb }], 'media one way')
  t.alike(appA.got, [{ text: 'hi', port: pa }], 'and the other')

  const signals = []
  b.call.on('signal', (key, data) => signals.push(data))
  a.call.signal(b.key, offer('through'))
  await waitFor(() => signals.length === 1)
  t.alike(signals, [offer('through')], 'signals too')
  t.is(sa.rawStream.remotePort, relay.port, 'still through the relay')
})
