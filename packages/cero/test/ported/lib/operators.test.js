import test from 'brittle'
import AbortController from 'bare-abort-controller'
import process from 'process'
import { rmSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { Readable } from 'streamx'
import b4a from 'b4a'

import { Context } from '../../../src/contexts/context.js'
import {
  put,
  set,
  get,
  del,
  watch,
  call,
  open,
  send,
  receive
} from '../../../src/operators/index.js'
import { onAbort } from '@cero-base/core/utils'
import { cero } from '../../../src/index.js'
import { build } from '../../../src/build/index.js'
import { spec } from '../fixtures/spec/index.js'
import { FakeStore, makeTestnet, waitUntil, ceroOpen } from '../helpers/index.js'
import { Identity } from '@cero-base/core/identity'
import { Mailbox } from '@cero-base/core/mailbox'
import hid from 'hypercore-id-encoding'
import crypto from 'hypercore-crypto'
import Hypercore from 'hypercore'
import c from 'compact-encoding'
import { seal, unseal } from '../../../src/lib/mail.js'
import { box } from '../../../src/lib/device.js'
import HypercoreStorage from 'hypercore-storage'
import Corestore from 'corestore'

test.configure({ timeout: 45000 })

const buildRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  '.build-operators'
)
process.on('exit', () => rmSync(buildRoot, { recursive: true, force: true }))

test('onAbort: returns a disposer that detaches the listener early', (t) => {
  const ctrl = new AbortController()
  let fired = 0
  const stop = onAbort(ctrl.signal, () => fired++)
  t.is(typeof stop, 'function', 'returns a disposer')
  stop() // manual unsubscribe — detach before abort
  ctrl.abort()
  t.is(fired, 0, 'listener detached, did not fire (no leak on the long-lived signal)')
})

test('onAbort: still fires on abort when not detached', (t) => {
  const ctrl = new AbortController()
  let fired = 0
  onAbort(ctrl.signal, () => fired++)
  ctrl.abort()
  t.is(fired, 1)
})

// a ref is its context, its name and its store: a context gives each table of its database one
test('Ref.attach: refuses to clobber a reserved member (fail loud)', (t) => {
  let msg = ''
  try {
    new Context('me', { database: new FakeStore({ close: { kind: 'collection' } }) })
  } catch (e) {
    msg = e.message
  }
  t.ok(/close/.test(msg), 'a ref named like a reserved member throws instead of clobbering')
  t.is(typeof Context.prototype.close, 'function', 'the reserved member is left intact')
})

test('Ref.attach: attaches a non-colliding ref', (t) => {
  const store = new FakeStore({ messages: { kind: 'collection', schema: '@x/messages' } })
  const target = new Context('me', { database: store })
  t.is(target.messages.name, 'messages')
  t.is(target.messages.store.refs.messages.kind, 'collection')
})

const ref = (store, name) => ({ ctx: { trace() {} }, name, store })

function makeRef(name, kind = 'collection') {
  const store = new FakeStore({ [name]: { kind } })
  return { ref: ref(store, name), store }
}

test('put: store.put(name, row)', async (t) => {
  const { ref, store } = makeRef('messages')
  const row = { text: 'hi' }
  const r = await put(ref, row)
  t.alike(store.calls[0], { op: 'put', name: 'messages', arg: row })
  t.alike(r, { op: 'put', name: 'messages', arg: row })
})

test('set: store.set(name, row)', async (t) => {
  const { ref, store } = makeRef('profile', 'single')
  await set(ref, { name: 'jb' })
  t.alike(store.calls[0], { op: 'set', name: 'profile', arg: { name: 'jb' } })
})

test('get: store.get(name, q)', async (t) => {
  const { ref, store } = makeRef('messages')
  await get(ref)
  t.alike(store.calls[0], { op: 'get', name: 'messages', arg: undefined })
  await get(ref, { limit: 10 })
  t.alike(store.calls[1], { op: 'get', name: 'messages', arg: { limit: 10 } })
})

test('del: store.del(name, id)', async (t) => {
  const { ref, store } = makeRef('messages')
  await del(ref, 'abc')
  t.alike(store.calls[0], { op: 'del', name: 'messages', arg: 'abc' })
})

test('watch: store.watch(name, q), without the changes flag', async (t) => {
  const { ref, store } = makeRef('messages')
  watch(ref, { limit: 5, changes: true })
  // the store is asked once its context is open: a turn later
  await waitUntil(() => store.calls.length)
  t.alike(store.calls[0], { op: 'watch', name: 'messages', arg: { limit: 5 } })
})

test('call: store.call(name, d)', async (t) => {
  const { ref, store } = makeRef('promote', 'action')
  await call(ref, { memberId: 'x' })
  t.alike(store.calls[0], { op: 'call', name: 'promote', arg: { memberId: 'x' } })
})

test('operators: each ref dispatches to its own name', async (t) => {
  const store = new FakeStore({ profile: { kind: 'single' }, messages: { kind: 'collection' } })
  await set(ref(store, 'profile'), { name: 'a' })
  await put(ref(store, 'messages'), { text: 'b' })
  t.is(store.calls[0].name, 'profile')
  t.is(store.calls[1].name, 'messages')
})

test('watch: changes are opt-in', async (t) => {
  const { ref, store } = makeRef('messages')
  const src = new Readable()
  store.watch = () => src
  const items = []
  watch(ref).on('data', (item) => items.push(item))
  src.push({ data: [{ id: 'a' }] })
  await waitUntil(() => items.length || null)
  t.alike(
    items[0],
    { data: [{ id: 'a' }], size: 1, limit: null, offset: 0, total: 1 },
    'the snapshot alone'
  )
})

test('watch: replaying the changes of every item rebuilds its data', async (t) => {
  const { ref, store } = makeRef('messages')
  const src = new Readable()
  store.watch = () => src
  const items = []
  watch(ref, { changes: true }).on('data', (item) => items.push(item))
  const a1 = { id: 'a', text: '1' }
  const b1 = { id: 'b', text: '1' }
  for (const data of [[a1], [a1, b1], [{ id: 'a', text: '2' }, b1], [b1]]) src.push({ data })
  await waitUntil(() => items.at(-1)?.data.length === 1 || null)

  t.ok(items[0].reset, 'the first item resets')
  t.absent(items.slice(1).some((item) => item.reset))
  const rows = new Map()
  for (const { changes } of items) {
    for (const { prev, next } of changes) {
      if (next) rows.set(next.id, next)
      else rows.delete(prev.id)
    }
  }
  t.alike([...rows.values()], [b1])
})

test('get and watch: an id reads one row, a room too', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => me.close())
  const room = await open(me.team, { name: 'a' })
  const { data: row } = await put(me.messages, { text: 'hi' })
  const first = async (stream) => {
    for await (const snap of stream) return snap
  }
  t.is((await get(me.team, room.id)).data?.name, 'a', 'a room by id')
  t.is((await get(me.team, 'nope')).data, null)
  t.alike(await first(watch(me.team, room.id)), await get(me.team, room.id))
  t.alike(await first(watch(me.messages, row.id)), await get(me.messages, row.id))
})

test('get: rooms list in the order they were added', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => me.close())
  const names = ['a', 'b', 'c', 'd', 'e', 'f']
  for (const name of names) await open(me.team, { name })
  t.alike(
    (await get(me.team)).data.map((row) => row.name),
    names
  )
})

async function twoTypes(t) {
  const dir = join(buildRoot, 'two-types')
  const notes = { notes: cero.t.collection({ text: cero.t.string }) }
  await build(dir, { expo: notes, group: notes }, { extensions: [] })
  const { spec: two } = await import(pathToFileURL(join(dir, 'index.js')).href)
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), two, { bootstrap: testnet.bootstrap, extensions: [] })
  t.teardown(() => me.close().catch(() => {}), { order: 5 })
  return me
}

test('handle refs: limit and total count only their own type', async (t) => {
  const me = await twoTypes(t)
  for (const n of [1, 2, 3]) {
    await open(me.group, { name: `group ${n}` })
    await open(me.expo, { name: `expo ${n}` })
  }

  const { data, total } = await get(me.expo, { limit: 2, total: true })
  t.alike(
    data.map((r) => r.name),
    ['expo 1', 'expo 2'],
    'a full page of expos'
  )
  t.is(total, 3, 'every expo counted, no group')

  const first = await new Promise((resolve) => {
    watch(me.expo, { limit: 2, total: true }).once('data', resolve)
  })
  t.is(first.data.length, 2, 'a watch pages the same')
  t.is(first.total, 3)
})

test('open by id: a handle of another type is INVALID, open or not', async (t) => {
  const me = await twoTypes(t)
  const expo = await open(me.expo, { name: 'fair' })
  await t.exception(open(me.group, { id: expo.id }), /INVALID/, 'while it is open')
  await expo.close()
  await t.exception(open(me.group, { id: expo.id }), /INVALID/, 'once it closed')
  t.is((await open(me.expo, { id: expo.id })).id, expo.id, 'its own type opens it')
})

test('singles: put is INVALID, and set returns the record with no fields of its own', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => me.close().catch(() => {}), { order: 5 })
  const cases = [
    [me.profile, { name: 'Ada' }],
    [me.local.settings, { entropy: b4a.from('seed') }]
  ]
  for (const [ref, row] of cases) {
    await t.exception(put(ref, row), /INVALID.*set/, `put on ${ref.name} says to use set`)
    const { data: written } = await set(ref, row)
    const { data: read } = await get(ref)
    for (const k of Object.keys(row)) t.alike(written[k], read[k], `${ref.name}.${k} as stored`)
    t.absent('createdAt' in written || 'updatedAt' in written, 'a single has no timestamps')
  }
})

test('open: an argument it does not know is INVALID, never a new handle', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => me.close().catch(() => {}), { order: 5 })
  for (const arg of [
    { id: undefined },
    { nmae: 'typo' },
    { name: 'a', id: 'b' },
    { invite: 5 },
    null,
    42
  ]) {
    await t.exception(open(me.team, arg), /INVALID/, JSON.stringify(arg))
  }
  t.is((await get(me.team)).data.length, 0, 'nothing was created')
  t.ok((await open(me.team, { name: 'real' })).id, '{ name } creates')
  t.ok((await open(me.team, { name: null })).id, 'a null name creates an unnamed handle')
  t.is((await get(me.team)).data.length, 2)
})

test('put(files): a type that is no printable text is INVALID, and no byte is stored', async (t) => {
  const { me } = await ceroOpen(t)
  // the store its files' bytes go to, as the files of a context hold it
  const blobs = await me.files.store._writing()
  const length = blobs.core.length
  for (const type of ['image/png\r\n', undefined]) {
    const err = await put(me.files, { data: b4a.from('x'), type }).catch((err) => err)
    t.is(err?.code, 'INVALID', JSON.stringify(type))
  }
  t.is(blobs.core.length, length, 'the blob core did not grow')
})

// two devices of two people on one testnet, and an address only the second can open
async function mailPair(t) {
  const { me: a, testnet, dir: dirA } = await ceroOpen(t)
  const { me: b, dir: dirB } = await ceroOpen(t, { testnet })
  const secret = Identity.randomBytes(32)
  return { a, b, secret, address: cero.derive(secret), testnet, dir: { a: dirA, b: dirB } }
}

function holds(me, key) {
  return me.device.network.store.storage.hasCore(crypto.discoveryKey(key))
}

test('cero.derive: one secret, one address, as a string', (t) => {
  const secret = Identity.randomBytes(32)
  t.is(typeof cero.derive(secret), 'string')
  t.is(cero.derive(secret), cero.derive(secret))
  t.is(cero.derive(secret), hid.encode(Mailbox.getAddress(secret)))
  t.not(cero.derive(Identity.randomBytes(32)), cero.derive(secret))
})

test("receive: a handler that throws reaches the app's onerror", async (t) => {
  const { me: a, testnet } = await ceroOpen(t)
  const errors = []
  const { me: b } = await ceroOpen(t, { testnet, onerror: (err) => errors.push(err.message) })
  const secret = Identity.randomBytes(32)
  const stop = receive(b, secret, () => {
    throw new Error('handler broke')
  })
  t.teardown(stop)

  await send(a, cero.derive(secret), { kind: 'pass' })
  await waitUntil(() => errors.length > 0, 10000).catch(() => {})
  t.alike(errors, ['handler broke'])
})

test('send → inbox: any value arrives with its verified sender', async (t) => {
  const { a, b, secret, address } = await mailPair(t)
  const got = []
  const stop = receive(b, secret, (data, sender) => got.push({ data, sender }))
  t.teardown(stop)

  await send(a, address, { kind: 'pass', unit: 5, at: [1, 2] })

  await waitUntil(() => got.length > 0)
  t.alike(got[0].data, { kind: 'pass', unit: 5, at: [1, 2] })
  t.is(got[0].sender.from, a.identity.id, 'from is the sender identity')
  t.is(got[0].sender.device, a.identity.device.id, 'device is the sending device')
  t.is(got[0].sender.id.length, 32, 'the message has an id')
})

test('seal: a message carries an id of its own, under the signature', async (t) => {
  const identity = new Identity()
  await identity.ready()
  const to = Mailbox.getAddress(Identity.randomBytes(32))
  const bytes = seal(identity, to, 'hi')
  t.is(unseal(to, bytes).id, unseal(to, bytes).id, 'the same message, the same id')
  t.not(unseal(to, seal(identity, to, 'hi')).id, unseal(to, bytes).id, 'sent again, another id')
  const { id, data, proof } = c.decode(c.any, bytes)
  t.is(id.byteLength, 16)
  const swapped = c.encode(c.any, { id: Identity.randomBytes(16), data, proof })
  t.is(unseal(to, swapped), null, 'an id swapped under the proof is dropped')
})

test('receive: a message signed for another address is dropped', async (t) => {
  const { a, b, secret, address } = await mailPair(t)
  const got = []
  t.teardown(receive(b, secret, (data) => got.push(data)))

  // a valid envelope, but sealed for somewhere else and redirected here
  const elsewhere = Mailbox.getAddress(Identity.randomBytes(32))
  await a.device.mailbox.send(hid.decode(address), seal(a.identity, elsewhere, 'redirected'))
  await send(a, address, 'meant')

  await waitUntil(() => got.length > 0)
  t.alike(got, ['meant'])
})

test('receive: bytes that are no envelope are dropped', async (t) => {
  const { a, b, secret, address } = await mailPair(t)
  const got = []
  t.teardown(receive(b, secret, (data) => got.push(data)))

  await a.device.mailbox.send(hid.decode(address), b4a.from('not an envelope'))
  await send(a, address, 'signed')

  await waitUntil(() => got.length > 0)
  t.alike(got, ['signed'])
  await waitUntil(async () => (await b.device.mailbox.inbox.list()).every((m) => m.handled))
  t.pass('nothing kept to hand over again')
})

test('receive: a message that is no envelope leaves no core behind', async (t) => {
  const { a, b, secret, address } = await mailPair(t)
  const got = []
  t.teardown(receive(b, secret, (data) => got.push(data)))

  await a.device.mailbox.send(hid.decode(address), b4a.from('not an envelope'))
  const [{ name }] = await a.device.mailbox.outbox.list()
  const { publicKey } = await a.device.network.store.createKeyPair(name)
  const key = Hypercore.key({
    version: a.device.network.store.manifestVersion,
    signers: [{ publicKey }]
  })
  await waitUntil(async () => (await a.device.mailbox.outbox.list()).length === 0)
  await waitUntil(async () => !(await holds(b, key)), 10000)
  t.pass('the core it came in is gone')
  t.alike(got, [], 'nothing handed over')
})

test('receive: a tampered message is dropped', async (t) => {
  const { a, b, secret, address } = await mailPair(t)
  const got = []
  t.teardown(receive(b, secret, (data) => got.push(data)))

  // the same proof over different data
  const to = hid.decode(address)
  const { proof } = c.decode(c.any, seal(a.identity, to, 'original'))
  const forged = c.encode(c.any, { data: c.encode(c.any, 'forged'), proof })
  await a.device.mailbox.send(to, forged)
  await send(a, address, 'intact')

  await waitUntil(() => got.length > 0)
  t.alike(got, ['intact'])
})

test('receive: what was sent while nobody listened arrives once it starts', async (t) => {
  const { a, b, secret, address } = await mailPair(t)
  const stop = receive(b, secret, () => {})
  await stop()

  await send(a, address, 'waited')
  const got = await new Promise((resolve) => {
    t.teardown(receive(b, secret, resolve))
  })
  t.is(got, 'waited')
})

test('receive: one signal stops a listener and keeps mail for the next listener', async (t) => {
  const { a, b, secret, address } = await mailPair(t)
  const controller = new AbortController()
  const opts = { signal: controller.signal }
  const seen = []
  const stop = receive(b, secret, (value) => seen.push(value), opts)
  await send(a, address, 'first')
  await waitUntil(() => seen.length)
  controller.abort()
  await stop()
  const off = receive(b, secret, (value) => seen.push(value), opts)
  await send(a, address, 'second')
  const got = await new Promise((resolve) => {
    t.teardown(receive(b, secret, resolve))
  })
  await off()
  t.alike(seen, ['first'])
  t.is(got, 'second')
})

test('send and inbox pass keep on to the mailbox', async (t) => {
  const { a, b, secret, address } = await mailPair(t)
  const seen = []
  const listen = b.device.mailbox.receive.bind(b.device.mailbox)
  b.device.mailbox.receive = (s, fn, opts) => seen.push(['receive', opts]) && listen(s, fn, opts)
  const post = a.device.mailbox.send.bind(a.device.mailbox)
  a.device.mailbox.send = (to, m, opts) => seen.push(['send', opts]) && post(to, m, opts)

  const got = []
  t.teardown(receive(b, secret, (data) => got.push(data), { keep: false }))
  await send(a, address, 'x', { keep: false })
  await waitUntil(() => got.length > 0)
  t.alike(seen, [
    ['receive', { keep: false }],
    ['send', { keep: false }]
  ])
})

test('send and inbox keep by default', async (t) => {
  const { a, b, secret, address } = await mailPair(t)
  const seen = []
  const listen = b.device.mailbox.receive.bind(b.device.mailbox)
  b.device.mailbox.receive = (s, fn, opts) => seen.push(opts.keep) && listen(s, fn, opts)
  const post = a.device.mailbox.send.bind(a.device.mailbox)
  a.device.mailbox.send = (to, m, opts) => seen.push(opts.keep) && post(to, m, opts)

  const got = []
  t.teardown(receive(b, secret, (data) => got.push(data)))
  await send(a, address, 'x')
  await waitUntil(() => got.length > 0)
  t.alike(seen, [true, true])
})

test('send: an address that is not one is INVALID', async (t) => {
  const { a } = await mailPair(t)
  await t.exception(send(a, 'nope', 'x'), /INVALID/)
})

test('unseal: an id of another length is dropped, however it was signed', async (t) => {
  const identity = new Identity()
  await identity.ready()
  const to = Mailbox.getAddress(Identity.randomBytes(32))
  const id = Identity.randomBytes(15)
  const data = c.encode(c.any, 'shifted')
  const proof = identity.sign(b4a.concat([b4a.from('cero/mail'), to, id, data]))
  t.is(unseal(to, c.encode(c.any, { id, data, proof })), null)
})

// the blocks of a device's local store that hold the text, read off the disk once it closed
async function inHistory(t, dir, text) {
  // Core's storage keeps a column family of its own in the folder: it is named to open it
  const storage = new HypercoreStorage(join(dir, 'main'), { columnFamilies: ['cero/local'] })
  const store = new Corestore(storage, { manifestVersion: 2 })
  const core = store.get({ name: 'local' })
  await core.ready()
  let hits = 0
  for (let i = 0; i < core.length; i++) {
    if (b4a.indexOf(await core.get(i, { raw: true }), b4a.from(text)) !== -1) hits++
  }
  t.ok(core.length > 0)
  await core.close()
  await store.close()
  await storage.close()
  return hits
}

test('send and inbox: a message is in neither local store, history included', async (t) => {
  const { a, b, secret, address, dir } = await mailPair(t)
  const text = 'words-that-stay-in-memory'
  const got = []
  const stop = receive(b, secret, (data) => got.push(data), { keep: false })
  await send(a, address, { text }, { keep: false })
  await waitUntil(() => got.length > 0)
  await waitUntil(async () => (await a.device.mailbox.outbox.list()).length === 0)
  await waitUntil(async () => (await b.device.mailbox.inbox.list()).every((m) => m.handled))
  await stop()
  await a.close()
  await b.close()
  t.is(await inHistory(t, dir.b, text), 0, 'not on the receiver')
  t.is(await inHistory(t, dir.a, text), 0, 'not on the sender')
})

test('send: an outbox row kept in the clear, as before rows said they are sealed, goes out sealed', async (t) => {
  const { a, b, secret, address, testnet, dir } = await mailPair(t)
  const to = hid.decode(address)
  const name = b4a.toHex(crypto.randomBytes(32))
  const message = seal(a.identity, to, 'from before')
  const id = b4a.toHex(crypto.randomBytes(16))
  await box(a.local.outbox).put({ id, name, address: to, message, keep: true })
  await a.close()

  const again = await cero(dir.a, spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => again.close().catch(() => {}), { order: 5 })
  const got = await new Promise((resolve) => {
    t.teardown(receive(b, secret, resolve))
  })
  t.is(got, 'from before')
  const core = again.device.network.store.get({ name })
  await core.ready()
  t.is(b4a.indexOf(await core.get(0), message), -1, 'not in the clear')
  await core.close()
})

test('send: an outbox row kept sealed, its core not written yet, goes out sealed once', async (t) => {
  const { a, b, secret, address, testnet, dir } = await mailPair(t)
  const to = hid.decode(address)
  const message = crypto.encrypt(seal(a.identity, to, 'sealed before'), to)
  const name = b4a.toHex(crypto.randomBytes(32))
  const id = b4a.toHex(crypto.randomBytes(16))
  await box(a.local.outbox).put({
    id,
    name,
    address: to,
    message,
    keep: true,
    sealed: true
  })
  await a.close()

  const again = await cero(dir.a, spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => again.close().catch(() => {}), { order: 5 })
  const got = await new Promise((resolve) => {
    t.teardown(receive(b, secret, resolve))
  })
  t.is(got, 'sealed before')
})

test('receive: keep false outlives a restart', async (t) => {
  const { a, b, secret, address, testnet, dir } = await mailPair(t)

  // a message b starts handling and never finishes before it closes
  const arrived = new Promise((resolve) => {
    const never = () => {
      resolve()
      return new Promise(() => {})
    }
    receive(b, secret, never, { keep: false })
  })
  await send(a, address, 'again')
  await arrived
  const [{ id }] = await b.device.mailbox.inbox.list()
  const key = b4a.from(id, 'hex')
  await b.close()

  const again = await cero(dir.b, spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => again.close().catch(() => {}), { order: 5 })
  t.ok(await holds(again, key), 'held while unhandled')
  const got = await new Promise((resolve) => {
    t.teardown(receive(again, secret, resolve, { keep: false }))
  })
  t.is(got, 'again')
  await waitUntil(async () => !(await holds(again, key)))
  t.pass('erased once handled, after the restart')
})

test('send: a message its owner closes on as it goes out is handed over once it opens again', async (t) => {
  const { a, b, secret, address, testnet, dir } = await mailPair(t)
  const got = []
  receive(b, secret, (data) => got.push(data))
  // the owner closes the moment its sender puts the block on the wire
  const get = a.device.network.store.get.bind(a.device.network.store)
  let closing = null
  a.device.network.store.get = (opts) => {
    const core = get(opts)
    if (opts?.name) core.on('upload', () => (closing ??= b.close()))
    return core
  }
  await send(a, address, 'hello')
  await waitUntil(() => !!closing)
  await closing
  t.is(got.length, 0, 'not handed to the closed owner')
  t.is((await a.device.mailbox.outbox.list()).length, 1, 'its sender still holds it')

  const again = await cero(dir.b, spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => again.close().catch(() => {}), { order: 5 })
  const after = []
  t.teardown(receive(again, secret, (data) => after.push(data)))
  await waitUntil(() => after.length > 0, 10000).catch(() => {})
  t.alike(after, ['hello'], 'handed over once it opens again')
  await waitUntil(async () => (await a.device.mailbox.outbox.list()).length === 0)
  t.pass('then its sender counts it delivered')
})

test('send: a message sent before a restart goes once, on its core, erased once read', async (t) => {
  const { a, b, secret, address, testnet, dir } = await mailPair(t)

  await send(a, address, 'later', { keep: false }) // nobody listens yet
  const [{ name }] = await a.device.mailbox.outbox.list()
  const core = a.device.network.store.get({ name })
  await core.ready()
  const { key } = core
  await core.close()
  t.ok(await holds(a, key), 'held until someone reads it')
  await a.close()

  const again = await cero(dir.a, spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => again.close().catch(() => {}), { order: 5 })
  const got = []
  t.teardown(receive(b, secret, (data) => got.push(data)))
  await waitUntil(() => got.length > 0)
  await waitUntil(async () => (await again.device.mailbox.outbox.list()).length === 0)
  t.alike(got, ['later'], 'once')
  await waitUntil(async () => !(await holds(again, key)))
  t.pass('its core erased once read')
})
