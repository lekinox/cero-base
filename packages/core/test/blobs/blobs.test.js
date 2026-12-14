import test from 'brittle'
import b4a from 'b4a'
import z32 from 'z32'
import c from 'compact-encoding'
import { Readable } from 'streamx'

import { Blobs, encodeId, decodeId } from '../../src/blobs/index.js'
import { getEncoding } from '../../src/lib/spec/index.js'
import { Identity } from '../../src/identity/index.js'
import { Network } from '../../src/network/index.js'
import {
  makeNet,
  makeTestnet,
  makeStore,
  connectPair,
  randomTopic,
  streamFromChunks,
  streamToBuffer,
  lifecycle
} from '../helpers/index.js'

test.configure({ timeout: 60000 })

async function makeBlobs(t, opts = {}) {
  const { store } = opts.store ? { store: opts.store } : await makeStore(t)
  const blobs = new Blobs({ store, encryptionKey: Identity.randomBytes(32), ...opts })
  await blobs.ready()
  t.teardown(() => blobs.close().catch(() => {}), { order: 1 })
  return { blobs, store }
}

// ─── construction ─────────────────────────────────────────────────────────

test('a failed network attachment closes the blob session and leaves the parent store open', async (t) => {
  const { store } = await makeStore(t)
  const network = {
    replicates: () => true,
    async ready() {},
    attach() {
      throw new Error('attach failed')
    }
  }
  const blobs = new Blobs({ store, network, encryptionKey: Identity.randomBytes(32) })
  await t.exception(blobs.ready(), /attach failed/)
  await blobs.close()
  t.ok(blobs.core.closed)
  t.ok(blobs._ns.closed)
  t.absent(store.closing)
})

test('a writer and a reader keep the original keys while opening', async (t) => {
  const { store } = await makeStore(t)
  const encryptionKey = Identity.randomBytes(32)
  const input = b4a.from(encryptionKey)
  const writer = new Blobs({ store, encryptionKey: input })
  const opening = writer.ready()
  input.fill(0)
  await opening
  const id = await writer.put(b4a.from('kept'))
  const key = b4a.from(writer.key)
  await writer.close()
  const reader = new Blobs({ store, encryptionKey, key })
  t.teardown(() => reader.close(), { order: 1 })
  key.fill(0)
  await reader.ready()
  t.alike(await reader.get(id, { wait: false }), b4a.from('kept'))
})

test('put: a buffered upload keeps its input bytes even when the caller reuses them', async (t) => {
  const { blobs } = await makeBlobs(t)
  const bytes = b4a.alloc(65537, 7)
  const pending = blobs.put(bytes)
  bytes.fill(2)
  const id = await pending
  const saved = await blobs.get(id)
  t.ok(saved.every((byte) => byte === 7))
  saved.fill(3)
  t.ok((await blobs.get(id)).every((byte) => byte === 7))
})

test('put: a source failure releases the blob writer before the next upload', async (t) => {
  const { blobs } = await makeBlobs(t)
  const input = new Readable({
    read(cb) {
      cb(new Error('upload stopped'))
    }
  })
  await t.exception(blobs.put(input), /upload stopped/)
  t.absent(blobs.hyperblobs.locked)
  const id = await blobs.put(b4a.from('next'))
  t.alike(await blobs.get(id), b4a.from('next'))
})

test('constructor: store is required', (t) => {
  t.exception.all(() => new Blobs(), /store is required/)
  t.exception.all(() => new Blobs({ encryptionKey: b4a.alloc(32, 1) }), /store is required/)
})

test('constructor: refuses a store its network does not replicate', async (t) => {
  const { store } = await makeStore(t)
  const { store: other } = await makeStore(t)
  const network = new Network({ store })
  const encryptionKey = Identity.randomBytes(32)
  t.exception.all(() => new Blobs({ store: other, network, encryptionKey }), /INVALID/)
  t.ok(
    new Blobs({ store: store.namespace('x'), network, encryptionKey }),
    'a session of its store is fine'
  )
})

test('constructor: encryptionKey is required, the identity never stands in', async (t) => {
  const { store } = await makeStore(t)
  const identity = new Identity()
  await identity.ready()
  t.exception.all(() => new Blobs({ store, identity }), /encryptionKey is required/)
})

test('constructor: accepts explicit encryptionKey', async (t) => {
  const { store } = await makeStore(t)
  const encryptionKey = b4a.alloc(32, 1)
  const blobs = new Blobs({ store, encryptionKey })
  t.alike(blobs.encryptionKey, encryptionKey)
})

test(`lifecycle: new Blobs({ … }), ready opens it and close closes it, each once`, async (t) => {
  const { store } = await makeStore(t)
  await lifecycle(t, new Blobs({ store, encryptionKey: Identity.randomBytes(32) }))
})

test('lifecycle: its core, key and id are there while it is open', async (t) => {
  const { store } = await makeStore(t)
  const blobs = new Blobs({ store, encryptionKey: Identity.randomBytes(32) })
  await blobs.ready()
  t.is(blobs.opened, true)
  t.ok(blobs.key)
  t.ok(blobs.discoveryKey)
  t.is(typeof blobs.id, 'string')
  t.ok(blobs.hyperblobs)
  await blobs.close()
  t.is(blobs.closed, true)
})

test('close releases the namespace session', async (t) => {
  const { store } = await makeStore(t)
  await store.ready()
  const sessions = store.corestores.size
  const encryptionKey = Identity.randomBytes(32)
  const first = new Blobs({ store, encryptionKey })
  await first.ready()
  const id = await first.put(b4a.from('x'))
  await first.close()
  t.is(store.corestores.size, sessions, 'a Blobs that wrote')

  // as a handle reads a file of an older epoch: open by key, get, close
  const again = new Blobs({ store, key: first.key, encryptionKey })
  await again.ready()
  t.alike(await again.get(id), b4a.from('x'))
  await again.close()
  t.is(store.corestores.size, sessions, 'and one opened by key')
})

test('id, key, discoveryKey are null before ready', async (t) => {
  const { store } = await makeStore(t)
  const blobs = new Blobs({ store, encryptionKey: Identity.randomBytes(32) })
  t.is(blobs.id, null)
  t.is(blobs.key, null)
  t.is(blobs.discoveryKey, null)
  t.teardown(() => blobs.close().catch(() => {}), { order: 1 })
})

// ─── put / get: buffer ────────────────────────────────────────────────────

test('put(buffer) returns a raw blobId; get(blobId) returns same bytes', async (t) => {
  const { blobs } = await makeBlobs(t)
  const data = b4a.from('hello world')
  const blobId = await blobs.put(data)
  t.is(typeof blobId.blockOffset, 'number')
  t.is(typeof blobId.byteLength, 'number')
  const out = await blobs.get(blobId)
  t.alike(out, data)
})

test('put(buffer) works with Uint8Array input', async (t) => {
  const { blobs } = await makeBlobs(t)
  const data = new Uint8Array([1, 2, 3, 4, 5])
  const blobId = await blobs.put(data)
  const out = await blobs.get(blobId)
  t.alike(b4a.toBuffer(out), b4a.from([1, 2, 3, 4, 5]))
})

test('put(buffer): blobId.byteLength matches the input size', async (t) => {
  const { blobs } = await makeBlobs(t)
  const data = b4a.alloc(1024 * 256, 7) // 256 KB
  const blobId = await blobs.put(data)
  t.is(blobId.byteLength, data.byteLength)
  const out = await blobs.get(blobId)
  t.alike(out, data)
})

// ─── put / get: stream ────────────────────────────────────────────────────

test('put(stream) returns a blobId; get(blobId) returns concatenated bytes', async (t) => {
  const { blobs } = await makeBlobs(t)
  const chunks = [b4a.from('one '), b4a.from('two '), b4a.from('three')]
  const blobId = await blobs.put(streamFromChunks(chunks))
  t.is(typeof blobId.blockOffset, 'number')
  const out = await blobs.get(blobId)
  t.alike(out, b4a.concat(chunks))
})

test('put(stream) streams many chunks without buffering all of them', async (t) => {
  const { blobs } = await makeBlobs(t)
  const chunks = []
  for (let i = 0; i < 64; i++) chunks.push(b4a.alloc(8192, i & 0xff))
  const blobId = await blobs.put(streamFromChunks(chunks))
  t.is(blobId.byteLength, 64 * 8192)
  const out = await blobs.get(blobId)
  t.alike(out, b4a.concat(chunks))
})

// ─── positional ids ──────────────────────────────────────────────────────

test('put: identical bytes get distinct positional blobIds (no dedup)', async (t) => {
  const { blobs } = await makeBlobs(t)
  const data = b4a.from('same content')
  const a = await blobs.put(data)
  const b = await blobs.put(data)
  t.not(a.blockOffset, b.blockOffset)
  t.alike(await blobs.get(a), data)
  t.alike(await blobs.get(b), data)
})

// ─── createReadStream (stream out) ───────────────────────────────────────

test('createReadStream(blobId) returns a Readable with original bytes', async (t) => {
  const { blobs } = await makeBlobs(t)
  const data = b4a.from('streaming back out')
  const blobId = await blobs.put(data)
  const out = await streamToBuffer(blobs.createReadStream(blobId))
  t.alike(out, data)
})

// ─── clear ───────────────────────────────────────────────────────────────

test('clear(blobId): get with wait:false returns null afterwards', async (t) => {
  const { blobs } = await makeBlobs(t)
  const blobId = await blobs.put(b4a.from('temp'))
  t.alike(await blobs.get(blobId), b4a.from('temp'))
  await blobs.clear(blobId)
  const out = await blobs.get(blobId, { wait: false })
  t.is(out, null)
})

// ─── escape hatch ────────────────────────────────────────────────────────

test('blobs.hyperblobs exposes the underlying instance', async (t) => {
  const { blobs } = await makeBlobs(t)
  t.ok(blobs.hyperblobs)
  t.is(typeof blobs.hyperblobs.put, 'function')
  t.is(typeof blobs.hyperblobs.get, 'function')
})

// ─── input validation ───────────────────────────────────────────────────

test('put: null/undefined input rejected', async (t) => {
  const { blobs } = await makeBlobs(t)
  await t.exception.all(() => blobs.put(null), /input is required/)
  await t.exception.all(() => blobs.put(undefined), /input is required/)
})

test('put: non-buffer non-stream input rejected', async (t) => {
  const { blobs } = await makeBlobs(t)
  await t.exception.all(() => blobs.put(42), /buffer or a Readable/)
  await t.exception.all(() => blobs.put('a string'), /buffer or a Readable/)
  await t.exception.all(() => blobs.put({}), /buffer or a Readable/)
})

// ─── methods after close ────────────────────────────────────────────────

test('methods after close throw', async (t) => {
  const { store } = await makeStore(t)
  const blobs = new Blobs({ store, encryptionKey: Identity.randomBytes(32) })
  await blobs.ready()
  const blobId = await blobs.put(b4a.from('ok'))
  await blobs.close()
  await t.exception.all(() => blobs.put(b4a.from('x')), /closed/)
  await t.exception.all(() => blobs.get(blobId), /closed/)
  await t.exception.all(() => blobs.clear(blobId), /closed/)
  t.exception(() => blobs.createReadStream(blobId), /closed/)
})

// ─── reopen by key ───────────────────────────────────────────────────────

test('open existing blob store by key on a separate store', async (t) => {
  const { store: storeA } = await makeStore(t)
  const encryptionKey = Identity.randomBytes(32)
  const a = new Blobs({ store: storeA, encryptionKey })
  await a.ready()
  await a.put(b4a.from('persist me'))
  const key = a.key
  await a.close()

  const { store: storeB } = await makeStore(t)
  const b = new Blobs({ store: storeB, encryptionKey, key })
  await b.ready()
  t.teardown(() => b.close().catch(() => {}))
  t.alike(b.key, key)
})

// ─── id codec (coreKey + raw blobId + type) ──────────────────────────────

const BlobId = getEncoding('@cero/blob-id')
const sampleKey = () => b4a.alloc(32, 0xab)
const sampleBlobId = () => ({ blockOffset: 3, blockLength: 1, byteOffset: 4096, byteLength: 128 })

test('encodeId/decodeId round-trips coreKey, blobId and type', (t) => {
  const coreKey = sampleKey()
  const blobId = sampleBlobId()
  const id = encodeId(coreKey, blobId, 'image/png')
  t.is(typeof id, 'string')
  t.ok(id.length > 0)
  const out = decodeId(id)
  t.alike(out.coreKey, coreKey)
  t.alike(out.blobId, blobId)
  t.is(out.type, 'image/png')
})

test('encodeId/decodeId round-trips a blobId field > 4 GiB', (t) => {
  const big = 0x1_0000_0001 // 4 GiB + 1, overflows uint32
  const coreKey = sampleKey()
  const blobId = { blockOffset: 70000, blockLength: 42, byteOffset: big, byteLength: big + 12345 }
  const id = encodeId(coreKey, blobId, 'video/mp4')
  const out = decodeId(id)
  t.alike(out.coreKey, coreKey)
  t.alike(out.blobId, blobId)
  t.is(out.type, 'video/mp4')
})

test('encodeId/decodeId round-trips an empty type', (t) => {
  const coreKey = sampleKey()
  const blobId = sampleBlobId()
  const id = encodeId(coreKey, blobId, '')
  const out = decodeId(id)
  t.is(out.type, '')
  t.alike(out.coreKey, coreKey)
  t.alike(out.blobId, blobId)
})

test('decodeId rejects a non-string id', (t) => {
  t.exception.all(() => decodeId(null), /id must be/)
  t.exception.all(() => decodeId(123), /id must be/)
  t.exception.all(() => decodeId(''), /id must be/)
})

test('decodeId rejects an id that is not valid z32', (t) => {
  t.exception.all(() => decodeId('!!!not-valid-z32!!!'), /valid z32/)
})

test('decodeId reads an id whatever type it was stored with', (t) => {
  t.is(decodeId(encodeId(sampleKey(), sampleBlobId(), 'image')).type, 'image')
  // as earlier builds, which checked no type, stored them
  for (const type of ['png', 'image/jpeg ', 'text/plain; name="résumé.txt"', 'image/png\r\n']) {
    const raw = { coreKey: sampleKey(), ...sampleBlobId(), type }
    t.is(decodeId(z32.encode(c.encode(BlobId, raw))).type, type, JSON.stringify(type))
  }
})

test('encodeId refuses a type that is no printable text', (t) => {
  for (const type of [
    undefined,
    null,
    1,
    'image/png\r\n',
    'image/png\nX-Evil: 1',
    'a\tb',
    'imagé/png'
  ]) {
    t.exception.all(
      () => encodeId(sampleKey(), sampleBlobId(), type),
      /INVALID/,
      JSON.stringify(type)
    )
  }
  t.ok(encodeId(sampleKey(), sampleBlobId(), ''), 'an empty one is no type')
})

test('decodeId rejects a truncated payload', (t) => {
  const short = z32.encode(b4a.alloc(8))
  t.exception.all(() => decodeId(short), /malformed|id/)
})

// ─── replication ────────────────────────────────────────────────────────

// Build A (writer) + B (replica of A) connected over the testnet.
async function makeReplicationPair(t, { topic } = {}) {
  const testnet = await makeTestnet(t)
  const { store: storeA } = await makeStore(t)
  const { store: storeB } = await makeStore(t)
  const netA = await makeNet(t, testnet, { store: storeA })
  const netB = await makeNet(t, testnet, { store: storeB })

  const blobsA = new Blobs({
    store: storeA,
    network: netA,
    encryptionKey: Identity.randomBytes(32)
  })
  await blobsA.ready()
  t.teardown(() => blobsA.close().catch(() => {}), { order: 1 })

  const blobsB = new Blobs({
    store: storeB,
    network: netB,
    key: blobsA.key,
    encryptionKey: blobsA.encryptionKey
  })
  await blobsB.ready()
  t.teardown(() => blobsB.close().catch(() => {}), { order: 1 })

  await connectPair(t, netA, netB, topic || blobsA.discoveryKey)

  return { blobsA, blobsB, netA, netB }
}

test('replication: peer B reads a blob put on peer A', async (t) => {
  const { blobsA, blobsB } = await makeReplicationPair(t)
  const payload = b4a.from('replicated payload')
  const blobId = await blobsA.put(payload)
  const out = await blobsB.get(blobId)
  t.alike(out, payload)
})

test('replication: 1 MB blob round-trips across the wire', async (t) => {
  const { blobsA, blobsB } = await makeReplicationPair(t)
  const payload = b4a.alloc(1024 * 1024, 7)
  const blobId = await blobsA.put(payload)
  const out = await blobsB.get(blobId)
  t.alike(out, payload)
})

test('replication: stream blob read from peer', async (t) => {
  const { blobsA, blobsB } = await makeReplicationPair(t)
  const chunks = [b4a.from('alpha '), b4a.from('beta '), b4a.from('gamma')]
  const blobId = await blobsA.put(streamFromChunks(chunks))
  const out = await streamToBuffer(blobsB.createReadStream(blobId))
  t.alike(out, b4a.concat(chunks))
})

test('replication: rides the connections a network already has, joining no topic of its own', async (t) => {
  const { blobsA, blobsB, netA, netB } = await makeReplicationPair(t, { topic: randomTopic() })
  t.absent(netA.state(blobsA.discoveryKey), 'the writer joined no blob topic')
  t.absent(netB.state(blobsB.discoveryKey), 'nor the reader')
  const payload = b4a.from('over the room link')
  const blobId = await blobsA.put(payload)
  t.alike(await blobsB.get(blobId), payload)
})
