import test from 'brittle'
import b4a from 'b4a'
import c from 'compact-encoding'
import z32 from 'z32'

import { Blobs, encodeId } from '../../src/blobs/index.js'
import { FileServer } from '../../src/blobs/server.js'
import { Identity } from '../../src/identity/index.js'
import { makeStore, fetch, lifecycle } from '../helpers/index.js'
import { getEncoding } from '../../src/lib/spec/index.js'

async function putBytes(t, bytes) {
  const { store } = await makeStore(t)
  const blobs = new Blobs({ store, encryptionKey: Identity.randomBytes(32) })
  await blobs.ready()
  t.teardown(() => blobs.close().catch(() => {}), { order: 10 })
  const blobId = await blobs.put(bytes)
  return { blobs, store, blobId }
}

// ─── construction ─────────────────────────────────────────────────────────

test(`lifecycle: new FileServer({ … }), ready opens it and close closes it, each once`, async (t) => {
  const { store } = await makeStore(t)
  await lifecycle(t, new FileServer({ store, resolve: () => null }))
})

test('lifecycle: it listens once ready, and one closed before that never listened', async (t) => {
  const { store } = await makeStore(t)
  const server = new FileServer({ store, resolve: () => null })
  t.is(server.server.listening, null, 'not listening before ready')
  await server.ready()
  t.ok(server.server.listening, 'listening once ready')
  await server.close()
  const unused = new FileServer({ store, resolve: () => null })
  await unused.close()
  t.is(unused.server.listening, null)
  t.is(unused.closed, true)
})

// ─── serving ──────────────────────────────────────────────────────────────

test('file-server: GET link(id) returns the exact bytes + content-type', async (t) => {
  const data = b4a.from('hello world')
  const type = 'text/plain'

  const { blobs, store, blobId } = await putBytes(t, data)
  const id = encodeId(blobs.key, blobId, type)

  const resolve = (coreKey) =>
    b4a.equals(coreKey, blobs.key) ? { key: coreKey, encryptionKey: blobs.encryptionKey } : null

  const server = new FileServer({ store, resolve })
  t.teardown(() => server.close(), { order: 1 })
  await server.ready()
  t.ok(server.port > 0, 'listening on a port')

  const res = await fetch(server.getLink(id))
  t.is(res.status, 200)
  t.is(res.headers.get('content-type'), type)

  const body = b4a.from(await res.arrayBuffer())
  t.alike(body, data, 'served bytes match the put bytes')
})

test('file-server: a stored type that is not safe in a header is served without it', async (t) => {
  const data = b4a.from('<svg/>')
  const { blobs, store, blobId } = await putBytes(t, data)
  // as an earlier build, or another member, could have stored it
  const raw = { coreKey: blobs.key, ...blobId, type: 'image/png\r\nX-Evil: 1' }
  const id = z32.encode(c.encode(getEncoding('@cero/blob-id'), raw))

  const resolve = () => ({ key: blobs.key, encryptionKey: blobs.encryptionKey })
  const server = new FileServer({ store, resolve })
  t.teardown(() => server.close(), { order: 1 })
  await server.ready()

  const res = await fetch(server.getLink(id))
  t.is(res.status, 200)
  t.absent(res.headers.get('x-evil'))
  t.alike(b4a.from(await res.arrayBuffer()), data, 'the bytes are served')
})

test('file-server: resolve -> null yields 404', async (t) => {
  const data = b4a.from('blocked')

  const { blobs, store, blobId } = await putBytes(t, data)
  const id = encodeId(blobs.key, blobId, 'application/octet-stream')

  const server = new FileServer({ store, resolve: () => null })
  t.teardown(() => server.close(), { order: 1 })
  await server.ready()

  const res = await fetch(server.getLink(id))
  t.is(res.status, 404)
})

test('file-server: close tears down the server', async (t) => {
  const data = b4a.from('bye')

  const { blobs, store, blobId } = await putBytes(t, data)
  const id = encodeId(blobs.key, blobId, 'application/octet-stream')

  const resolve = (coreKey) =>
    b4a.equals(coreKey, blobs.key) ? { key: coreKey, encryptionKey: blobs.encryptionKey } : null

  const server = new FileServer({ store, resolve })
  await server.ready()
  const url = server.getLink(id)

  t.is((await fetch(url)).status, 200, 'serves while open')

  await server.close()
  // its port is anyone's again: whoever answers there now does not serve the link
  const res = await fetch(url).catch(() => null)
  t.not(res?.status, 200, 'not served after close')
})
