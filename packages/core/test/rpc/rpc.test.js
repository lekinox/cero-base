import test from 'brittle'
import b4a from 'b4a'

import { RPCServer, RPCClient, bindCodec } from '../../src/rpc/index.js'
import { spec as echoSpec, types as T } from '../fixtures/echo-spec.js'
import { pair, lifecycle } from '../helpers/index.js'

// ─── helpers ──────────────────────────────────────────────────────────────

function freshSpec() {
  return { rpc: echoSpec.rpc, schema: echoSpec.schema, meta: echoSpec.meta }
}

// ─── codec ────────────────────────────────────────────────────────────────

test('binary results do not alias the encoded RPC frame', (t) => {
  const schema = {
    encode: (_, row) => row.bytes,
    decode: (_, bytes) => ({ bytes })
  }
  const { codec } = bindCodec({ schema })
  const row = { bytes: b4a.from('private') }
  const single = codec.encodeRow('row', row)
  const batch = codec.encodeRows('row', [row])
  codec.decodeRow('row', single).bytes.fill(0)
  codec.decodeRows('row', batch)[0].bytes.fill(0)
  t.alike(codec.decodeRow('row', single).bytes, b4a.from('private'))
  t.alike(codec.decodeRows('row', batch)[0].bytes, b4a.from('private'))
})

test('bindCodec: attaches all codec methods', async (t) => {
  const spec = freshSpec()
  bindCodec(spec)
  const c = spec.codec
  t.ok(typeof c.encodeRow === 'function')
  t.ok(typeof c.decodeRow === 'function')
  t.ok(typeof c.encodeRows === 'function')
  t.ok(typeof c.decodeRows === 'function')
  t.ok(typeof c.encodeCreate === 'function')
  t.ok(typeof c.decodeCreate === 'function')
  t.ok(typeof c.encodeAction === 'function')
  t.ok(typeof c.decodeAction === 'function')
})

test('bindCodec: returns spec for chaining', async (t) => {
  const spec = freshSpec()
  t.is(bindCodec(spec), spec)
})

test('bindCodec: rejects null spec', async (t) => {
  t.exception.all(() => bindCodec(null), /spec is required/)
  t.exception.all(() => bindCodec({}), /spec\.schema is required/)
})

test('encodeRow / decodeRow: round-trip', async (t) => {
  const spec = freshSpec()
  bindCodec(spec)
  const row = { id: 'r1', text: 'hello' }
  const buf = spec.codec.encodeRow(T.ROW, row)
  t.ok(b4a.isBuffer(buf))
  const back = spec.codec.decodeRow(T.ROW, buf)
  t.alike(back, row)
})

test('encodeRow: null row → empty buffer, decode → undefined', async (t) => {
  const spec = freshSpec()
  bindCodec(spec)
  const buf = spec.codec.encodeRow(T.ROW, null)
  t.is(buf.length, 0)
  t.is(spec.codec.decodeRow(T.ROW, buf), undefined)
})

test('encodeRows / decodeRows: round-trip preserves order', async (t) => {
  const spec = freshSpec()
  bindCodec(spec)
  const rows = [
    { id: '1', text: 'one' },
    { id: '2', text: 'two' },
    { id: '3', text: 'three' }
  ]
  const buf = spec.codec.encodeRows(T.ROW, rows)
  const original = b4a.from(buf)
  const back = spec.codec.decodeRows(T.ROW, buf)
  t.is(back.length, 3)
  t.alike(back, rows)
  back[0].text = 'edited'
  back.pop()
  t.alike(buf, original)
  t.alike(spec.codec.decodeRows(T.ROW, buf), rows)
})

test('encodeRows / decodeRows: empty array round-trip', async (t) => {
  const spec = freshSpec()
  bindCodec(spec)
  const buf = spec.codec.encodeRows(T.ROW, [])
  const back = spec.codec.decodeRows(T.ROW, buf)
  t.alike(back, [])
})

test('decodeRows: empty buffer → []', async (t) => {
  const spec = freshSpec()
  bindCodec(spec)
  t.alike(spec.codec.decodeRows(T.ROW, b4a.alloc(0)), [])
})

test('encodeCreate / decodeCreate: round-trip with id', async (t) => {
  const spec = freshSpec()
  bindCodec(spec)
  const buf = spec.codec.encodeCreate({ id: 'abc', name: 'Cesar' })
  const back = spec.codec.decodeCreate(buf)
  t.is(back.id, 'abc')
  t.is(back.name, 'Cesar')
})

test('encodeCreate: null → empty buffer; decode empty → {}', async (t) => {
  const spec = freshSpec()
  bindCodec(spec)
  const buf = spec.codec.encodeCreate(null)
  t.is(buf.length, 0)
  t.alike(spec.codec.decodeCreate(buf), {})
})

test('encodeAction / decodeAction: round-trip via handle ref', async (t) => {
  const spec = freshSpec()
  bindCodec(spec)
  const handle = { promote: { schema: T.PROMOTE } }
  const input = { id: 'u1', role: 'admin' }
  const buf = spec.codec.encodeAction(handle, 'promote', input)
  const back = spec.codec.decodeAction(handle, 'promote', buf)
  t.alike(back, input)
})

test('encodeAction: throws on unknown op', async (t) => {
  const spec = freshSpec()
  bindCodec(spec)
  const handle = { promote: { schema: T.PROMOTE } }
  t.exception.all(() => spec.codec.encodeAction(handle, 'nope', {}), /unknown action/)
  t.exception.all(() => spec.codec.decodeAction(handle, 'nope', b4a.alloc(0)), /unknown action/)
})

test('encodeAction: null data → empty buffer', async (t) => {
  const spec = freshSpec()
  bindCodec(spec)
  const handle = { promote: { schema: T.PROMOTE } }
  const buf = spec.codec.encodeAction(handle, 'promote', null)
  t.is(buf.length, 0)
  t.is(spec.codec.decodeAction(handle, 'promote', buf), undefined)
})

// ─── construction ─────────────────────────────────────────────────────────

for (const RPC of [RPCServer, RPCClient]) {
  test(`constructor: ${RPC.name} needs an ipc stream and a spec with its rpc`, (t) => {
    const [ipc] = pair()
    t.exception.all(() => new RPC(), /ipc is required/)
    t.exception.all(() => new RPC({ spec: freshSpec() }), /ipc is required/)
    t.exception.all(() => new RPC({ ipc }), /spec is required/)
    t.exception.all(() => new RPC({ ipc, spec: { schema: {} } }), /spec\.rpc is required/)
    const listeners = ipc.listenerCount('data')
    t.exception(() => new RPC({ ipc, spec: { rpc: freshSpec().rpc } }), /spec\.schema is required/)
    t.is(ipc.listenerCount('data'), listeners)
  })

  test(`lifecycle: new ${RPC.name}({ … }), ready opens it and close closes it, each once`, async (t) => {
    const [ipc, other] = pair()
    await lifecycle(t, new RPC({ ipc, spec: freshSpec() }))
    other.destroy()
  })
}

test('RPCServer.ready() binds codec on the spec', async (t) => {
  const spec = freshSpec()
  const [s, c] = pair()
  const server = new RPCServer({ ipc: s, spec })
  await server.ready()
  t.ok(spec.codec)
  t.ok(typeof spec.codec.encodeRow === 'function')
  await server.close()
  t.ok(s.destroyed)
  c.destroy()
})

test('RPCClient.ready() binds codec on the spec', async (t) => {
  const spec = freshSpec()
  const [s, c] = pair()
  const client = new RPCClient({ ipc: c, spec })
  await client.ready()
  t.ok(spec.codec)
  await client.close()
  c.destroy()
  s.destroy()
})

test('close(): destroys the stream', async (t) => {
  const spec = freshSpec()
  const [s, c] = pair()
  const server = new RPCServer({ ipc: s, spec })
  await server.ready()
  await server.close()
  t.ok(s.destroyed)
  c.destroy()
})

// ─── RPCServer / RPCClient end-to-end with subclasses ────────────────────

test('early frame: a request arriving before ready() is held, then answered', async (t) => {
  class EchoServer extends RPCServer {
    async _open() {
      this.rpc.onPing(async (msg) => `pong:${msg}`)
      await super._open()
    }
  }
  class EchoClient extends RPCClient {
    ping(msg) {
      return this.rpc.ping(msg)
    }
  }
  const [s, c] = pair()
  const server = new EchoServer({ ipc: s, spec: freshSpec() })
  const client = new EchoClient({ ipc: c, spec: freshSpec() })
  await client.ready()

  const pending = client.ping('early') // frame reaches the server pre-ready
  await new Promise((r) => setTimeout(r, 50))
  await server.ready()

  t.is(await pending, 'pong:early', 'held until open — never dispatched into a blind peer')
  await client.close()
  await server.close()
})

test('subclass: server registers handler, client invokes method', async (t) => {
  class EchoServer extends RPCServer {
    async _open() {
      await super._open()
      this.rpc.onPing(async (msg) => `pong:${msg}`)
    }
  }
  class EchoClient extends RPCClient {
    ping(msg) {
      return this.rpc.ping(msg)
    }
  }
  const specServer = freshSpec()
  const specClient = freshSpec()
  const [s, c] = pair()
  const server = new EchoServer({ ipc: s, spec: specServer })
  const client = new EchoClient({ ipc: c, spec: specClient })
  await server.ready()
  await client.ready()
  const res = await client.ping('hi')
  t.is(res, 'pong:hi')
  await client.close()
  await server.close()
})
