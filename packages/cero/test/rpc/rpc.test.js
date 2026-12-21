import { Duplex } from 'streamx'
import { encode, createNotification } from 'blind-push'
import { serve, Server } from '../../src/rpc/server.js'
import * as client from '../../src/rpc/client.js'
import * as verbs from '../../src/operators/index.js'
import { test, makeTestnet, spec, waitFor } from '../utils.js'

const { put, get, set, del, watch, open, close, invite, reveal } = client
const { accept, leave, suspend, resume, download } = client
const { send } = client.cero
import { STATUS, cero, peek, derive } from '../../src/index.js'

const real = { ...verbs, peek, derive }
import { RPC_VERBS } from '../../src/lib/constants.js'

// a pipe: what one end writes the other reads, and an end that goes takes the other with it
function pair() {
  const ends = []
  const end = (other) =>
    new Duplex({
      write: (data, cb) => cb(null, ends[other].push(data)),
      predestroy: () => ends[other].destroy()
    })
  ends.push(end(1), end(0))
  return ends
}

// the UI's client behind a context, to ask the worker what the operators never would
const clientOf = (ctx) => ctx[Object.getOwnPropertySymbols(ctx)[0]]
const raw = (me, verb, on) =>
  clientOf(me)
    .verb(me, verb, on)
    .catch((err) => err.code || err)
const said = (stream) => new Promise((resolve) => stream.once('data', resolve))

test('worker startup snapshots settings and treats undefined bootstrap as omitted', async (t) => {
  const [worker, ui] = pair()
  const pairing = { timeout: 0 }
  const server = await serve(worker, spec, {
    storage: await t.tmp(),
    bootstrap: undefined,
    pairing
  })
  t.teardown(() => server.close())
  pairing.timeout = 10
  t.is(server.options.pairing.timeout, 0)
  t.absent(Object.hasOwn(server.options, 'bootstrap'))
  t.is(await client.cero.peek(ui, spec), null)
  t.absent(server.me)
})

// Cero in a worker and the UI of its app, at the two ends of one pipe
async function served(t, opts = {}, how = {}) {
  const testnet = await makeTestnet(t)
  const [theirs, mine] = pair()
  const storage = await t.tmp()
  const server = await serve(theirs, spec, { storage, bootstrap: testnet.bootstrap, ...opts })
  const errors = []
  const me = await client.cero(mine, spec, { onerror: (err) => errors.push(err), ...how })
  t.teardown(() => server.close())
  return { server, me, errors, mine, testnet }
}

test('the UI is you, as the worker has you: your id, this device, your tables by name', async (t) => {
  const { server, me } = await served(t, { name: 'laptop' })
  t.is(me.id, server.me.id, 'who you are')
  t.is(server.id, me.id, 'the worker says who too')
  t.is(server.identity, server.me.identity)
  t.alike(me.device, { id: server.me.device.id, name: 'laptop' }, 'on this device')
  t.ok(
    me.messages && me.team && me.local.tasks,
    "with your tables, your types and the device's own"
  )
  t.ok(me.devices && me.requests && me.status, 'and the ones Cero gives every context')
  t.absent(me.local.master || me.local.keypair, 'and none the device keeps for itself')
  const here = Object.keys(real).filter((name) => !client.cero[name])
  t.alike(
    here.sort(),
    ['derive', 'hook', 'receive', 'tx'],
    'every operator but these: local storage, address derivation and worker callbacks'
  )
  const shared = Object.keys(client.cero).filter((name) => name !== 'peek' && name in real)
  t.alike(
    shared.filter((name) => client.cero[name] !== cero[name]),
    [],
    'and each is the very function the worker has: one API, whichever side holds what it is given'
  )
  const flat = Object.keys(client).filter((name) => !['Client', 'cero'].includes(name))
  t.alike(
    flat.filter((name) => client.cero[name] !== client[name]),
    [],
    'each is on cero too, as cero.put'
  )
  const calls = ['dial', 'declineCall', 'end', 'lane', 'signal', 'level', 'verify']
  t.ok(
    RPC_VERBS.every((verb) => typeof real[verb] === 'function' || calls.includes(verb)),
    'and each it asks for by name is one, or one of the calls'
  )
})

test('one operator serves both sides: given what the UI holds it asks the worker, given what the worker holds it runs', async (t) => {
  const { server, me } = await served(t)
  // the worker's entry, given the UI's you
  await cero.put(me.messages, { text: 'from the UI' })
  const ctx = await cero.open(me.team, { name: 'mixed' })
  t.is(ctx.type, 'team', 'a shared context made through the worker, held by the UI')
  await cero.put(ctx.messages, { text: 'in it' })
  t.is((await cero.get(ctx.messages)).data[0].text, 'in it')
  // the UI's entry, given the worker's you
  t.is((await client.cero.get(server.me.messages)).data[0].text, 'from the UI')
  await client.cero.put(server.me.messages, { text: 'from the worker' })
  t.is((await get(me.messages)).data.length, 2, 'both wrote the same table')
  // what takes a function runs where the data is
  t.exception(() => cero.tx(me, async () => {}), /INVALID: tx runs in the worker/)
  t.exception(
    () => cero.hook(me.messages, { before: () => {} }),
    /INVALID: hook runs in the worker/
  )
  t.exception(
    () => cero.receive(me, Buffer.alloc(32), () => {}),
    /INVALID: receive runs in the worker/
  )
  await cero.close(ctx)
})

test('rows: the UI writes, reads, changes and deletes through the worker, and a watch follows each', async (t) => {
  const { server, me } = await served(t)
  const seen = []
  const stream = watch(me.messages, { changes: true })
  stream.on('data', (item) => seen.push(item))

  const { data: row } = await put(me.messages, { text: 'hi' })
  t.is((await get(me.messages, row.id)).data.text, 'hi', 'read back')
  t.is((await real.get(server.me.messages)).data.length, 1, 'it is in the worker')
  await set(me.messages, { id: row.id, text: 'hi again' })
  await waitFor(() => seen.at(-1)?.data[0]?.text === 'hi again')
  t.ok(
    seen[0].reset && seen.at(-1).changes.length,
    'the watch said the first rows, then each change'
  )
  await del(me.messages, row.id)
  t.is((await get(me.messages)).data.length, 0, 'deleted')

  await put(me.local.tasks, { text: 'only here' })
  t.is((await get(me.local.tasks)).data[0].text, 'only here', 'a table of the device too')
  stream.destroy()
})

test('a shared context from the UI: made, written in, an invite given, closed; an error crosses with its code', async (t) => {
  const { server, me } = await served(t)
  const room = await open(me.team, { name: 'Builders' })
  t.is(room.type, 'team', 'of its type')
  await put(room.messages, { text: 'in it' })
  t.is((await get(room.messages)).data[0].text, 'in it', 'with its own tables')
  t.is(typeof (await invite(room)), 'string', 'and an operator on it')
  t.is(server.me.shared.contexts.length, 1, 'open in the worker')

  const refused = await put(room.messages, { nope: 1 }).catch((err) => err)
  t.is(refused.code, 'INVALID', 'what the worker refuses is refused here, by its code')
  await close(await open(me.team, { id: room.id }))
  t.is((await get(room.messages)).data.length, 1, 'opened twice and closed once, it is still held')
  await close(room)
  const gone = await put(room.messages, { text: 'late' }).catch((err) => err)
  t.is(gone.code, 'UNKNOWN', "closed, it is the UI's no more")
})

test('only what the spec lists is reached: no table the device keeps for itself, no member of a context, no operator kept in the worker', async (t) => {
  const { server, me } = await served(t)
  t.absent(me.local['pending-tasks'], 'the client exposes no ref for private tasks')
  t.is(await raw(me, 'get', ['master', true]), 'UNKNOWN', 'not your seed')
  t.is(
    await raw(me, 'get', ['pending-tasks', true]),
    'UNKNOWN',
    'not what the device has still to finish'
  )
  t.is(await raw(me, 'get', ['device', false]), 'UNKNOWN', 'not a resource of the context')
  t.is(await raw(me, 'tx', [null, false]), 'UNKNOWN', 'not an operator that takes a function')

  t.ok(
    (await raw(me, 'invite', ['messages', false])) instanceof Error,
    'an operator that breaks fails its call'
  )
  t.is((await get(me.messages)).data.length, 0, 'and the worker goes on')
  await raw(me, 'close', [null, false])
  t.ok(server.me.opened && !server.me.closing, 'your own close, asked by name, closes nothing here')
})

test('a page that reloads lets go of what the old page held and watched', async (t) => {
  const testnet = await makeTestnet(t)
  const [theirs, mine] = pair()
  const server = await serve(theirs, spec, {
    storage: await t.tmp(),
    bootstrap: testnet.bootstrap,
    handles: { idle: 0 }
  })
  t.teardown(() => server.close())
  const me = await client.cero(mine, spec)
  const room = await open(me.team, { name: 'Builders' })
  await open(me.team, { id: room.id })
  const stream = watch(room.messages)
  await new Promise((resolve) => stream.once('data', resolve))

  await clientOf(me).rpc.init({})
  await waitFor(() => server.me.shared.contexts.length === 0)
  t.pass('both opens were let go, and the worker closed it')
  await waitFor(() => stream.destroyed)
  t.pass('and its watch ended')
})

// a worker on `storage` and the UI's end of its pipe, not yet connected
async function worker(t, testnet, storage, opts = {}) {
  const [theirs, mine] = pair()
  const server = await serve(theirs, spec, { storage, bootstrap: testnet.bootstrap, ...opts })
  t.teardown(() => server.close())
  return { server, mine }
}

test('a new folder holds nobody until the UI says who: nothing makes you new, a phrase makes you who you were', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const words = await real.reveal(phone)

  const first = await worker(t, testnet, await t.tmp())
  t.absent(first.server.me, 'nobody yet')
  const refused = await client
    .cero(first.mine, spec, { phrase: 'not a phrase' })
    .catch((err) => err)
  t.ok(
    refused instanceof Error && !first.server.me,
    'a phrase that is none is refused, and still nobody'
  )
  const made = await client.cero(first.mine, spec)
  t.is(made.id, first.server.me.id, 'new, as the UI connected')

  const again = await worker(t, testnet, await t.tmp())
  const back = await client.cero(again.mine, spec, { phrase: words })
  t.is(back.id, phone.id, 'you, by your phrase')
  t.is(await reveal(back), words, 'and your phrase reads the same from the UI')
  await real.close(phone)
})

test('a folder that holds you opens as the worker starts, and the UI that connects is you', async (t) => {
  const testnet = await makeTestnet(t)
  const storage = await t.tmp()
  const before = await cero(storage, spec, { bootstrap: testnet.bootstrap })
  const { id } = before
  await real.close(before)

  const [theirs, mine] = pair()
  const onerror = (err) => t.fail(err.message)
  const server = new Server(theirs, spec, { storage, bootstrap: testnet.bootstrap, onerror })
  t.teardown(() => server.close())
  const connecting = client.cero(mine, spec, { onerror })
  await server.ready()
  await waitFor(() => server.me)
  t.pass('open with no UI to say so, started once')
  t.is(
    (await connecting).id,
    id,
    'and a UI that connected before it was ready is who the folder holds'
  )
})

test('linked from the UI: the request is shown as it is sent, and the UI is then your other device', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const { server, mine } = await worker(t, testnet, await t.tmp())
  let shown = null
  const linking = client.cero(mine, spec, {
    invite: await real.invite(phone),
    onpairing: (id) => (shown = id)
  })
  const asked = async () => (await real.get(phone.requests, { status: STATUS.ASKING })).data[0]
  const request = await waitFor(asked)
  t.is(shown, request.id, 'the request the phone lists is the one the UI showed')
  await real.accept(phone, request)
  const me = await linking
  t.is(me.id, phone.id, 'you')
  t.is(me.device.id, server.me.device.id, "on the worker's device")
  await real.close(phone)
})

test('from a UI that is someone: a phrase or an invite makes it another you, and a refusal leaves you as you were', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const { server, mine } = await worker(t, testnet, await t.tmp())
  const me = await client.cero(mine, spec)
  const room = await open(me.team, { name: 'held by the page' })

  t.is((await cero.switch(me, { phrase: await reveal(me) })).id, me.id, 'your own phrase is you')
  t.is((await get(room.messages)).data.length, 0, 'and what the page held is still held')

  const refused = await cero.switch(me, { invite: 'not an invite' }).catch((err) => err)
  t.ok(refused.code, 'a refusal crosses with its code')
  await t.exception(cero.switch(me, { phrase: '' }), /REQUIRED/, 'no phrase is no restore')
  t.is(server.me.id, me.id, 'and you are who you were')

  const [was, words] = [me.id, await real.reveal(phone)]
  const other = await cero.switch(me, { phrase: words })
  t.is(other, me, 'the you the page holds, changed in place')
  t.not(me.id, was)
  t.is(me.id, phone.id, 'another phrase is another you')
  t.is(server.me.id, phone.id, 'in the worker too')
  t.is(await reveal(me), words, 'and what the page held of you still answers, as the new you')
  await real.close(phone)
})

test('what goes wrong in the background is heard by the UI while one is connected, by the worker when none is', async (t) => {
  const testnet = await makeTestnet(t)
  const heard = []
  const { server, mine } = await worker(t, testnet, await t.tmp(), {
    onerror: (err) => heard.push(err)
  })
  const errors = []
  const me = await client.cero(mine, spec, { onerror: (err) => errors.push(err) })
  await waitFor(() => server.errors.size === 1)

  server.me.onerror(Object.assign(new Error('boom'), { code: 'BOOM' }))
  await waitFor(() => errors.length === 1)
  t.alike([errors[0].message, errors[0].code], ['boom', 'BOOM'], 'with its message and its code')
  t.is(heard.length, 0, 'and not by the worker')

  await close(me)
  await waitFor(() => server.errors.size === 0)
  t.ok(server.me.opened && !server.me.closing, 'the UI gone, you stay open in the worker')
  server.me.onerror(new Error('alone'))
  t.is(heard.length, 1, 'and it hears its own errors again')
  t.is(errors.length, 1, 'the pipe closing was no error for the UI')
})

test('a watch: one the UI drops ends in the worker, one whose context closes ends in the UI, one on what is not listed says why', async (t) => {
  const { server, me } = await served(t, { handles: { idle: 0 } })
  const dropped = watch(me.messages)
  await said(dropped)
  const owned = server.me._owned.size
  dropped.destroy()
  await waitFor(() => server.streams.size === 0 && server.me._owned.size === owned - 1)
  t.pass('the worker follows it no more')

  const room = await open(me.team, { name: 'Builders' })
  const ended = watch(room.messages)
  await said(ended)
  await close(room)
  await waitFor(() => ended.destroyed)
  t.pass('closed in the worker, its watch ends here')

  const refused = watch({ ctx: me, name: 'master', local: true })
  const why = await new Promise((resolve) => refused.once('error', resolve))
  t.is(why.code, 'UNKNOWN', 'and one on a table the device keeps is refused, with why')
})

test('a UI that goes away closes nothing of yours: what it held is let go, and you stay open in the worker', async (t) => {
  const { server, me } = await served(t, { handles: { idle: 0 } })
  await open(me.team, { name: 'Builders' })
  const stream = watch(me.messages)
  stream.on('error', (err) => t.fail(err.message))
  await said(stream)
  await close(me)
  await waitFor(() => stream.destroyed && server.me.shared.contexts.length === 0)
  t.ok(server.me.opened && !server.me.closing, 'let go, and you are still open')
})

test('a worker closed while a link waits for a device of yours: it closes, the UI hears it, and the folder goes on linking', async (t) => {
  const testnet = await makeTestnet(t)
  const phone = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const storage = await t.tmp()
  const { server, mine } = await worker(t, testnet, storage)
  let shown = null
  const linking = client.cero(mine, spec, {
    invite: await real.invite(phone),
    onpairing: (id) => (shown = id)
  })
  const ended = linking.catch((err) => err)
  await waitFor(() => shown)

  await server.close()
  t.ok((await ended) instanceof Error, 'the link ended for the UI')
  t.is(await peek(storage, spec), 'linking', 'and the folder still waits to be let in')
  await real.close(phone)
})

test('from the UI: someone asks to join and is let in, and what you read is what the worker reads', async (t) => {
  const { server, me, testnet } = await served(t)
  const room = await open(me.team, { name: 'Builders' })
  const bob = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const joining = real.open(bob.team, { invite: await invite(room, { confirm: true }) })
  const asked = async () => (await get(room.requests, { status: STATUS.ASKING })).data[0]
  await accept(room, await waitFor(asked))
  const bobs = await joining
  await waitFor(async () => (await get(room.members)).data.length === 2)
  t.pass('their request read here, let in from here, a member')

  for (const text of ['one', 'two', 'three']) await put(room.messages, { text })
  const [inWorker] = server.me.shared.contexts
  for (const query of [undefined, { limit: 2 }, { reverse: true, limit: 1 }]) {
    const here = await get(room.messages, query)
    t.alike(here, await real.get(inWorker.messages, query), 'rows by ' + JSON.stringify(query))
  }
  t.alike((await get(room.status)).data, (await real.get(inWorker.status)).data, 'its status')

  const { data: file } = await put(room.files, { data: Buffer.from('cover'), type: 'image/png' })
  const { data: note } = await put(room.notes, { text: 'with a file', cover: file.id })
  const read = (await get(room.notes, note.id)).data.cover
  t.alike(read, (await real.get(inWorker.notes, note.id)).data.cover, 'a file field, with its url')
  t.ok(read.url && read.size === 5, 'served by the worker')
  t.is((await download(room.files, file)).data.url, file.url, 'and brought here by a download')
  const { data: his } = await real.put(bobs.files, { data: Buffer.from('his'), type: 'text/plain' })
  await waitFor(async () => (await get(room.files, his.id)).data)
  t.is((await download(room.files, his)).data.id, his.id, 'one from another member too')

  const got = []
  const secret = Buffer.alloc(32, 7)
  real.receive(bob, secret, (value) => got.push(value))
  await send(me, derive(secret), { hi: 1 })
  await waitFor(() => got.length === 1)
  t.alike(got[0], { hi: 1 }, 'mail sent from the UI arrives')
  await send(room, derive(secret), { hi: 2 })
  await waitFor(() => got.length === 2)
  t.alike(got[1], { hi: 2 }, 'mail sent from a room arrives')
  await real.close(bob)
})

// the platform's messaging service: what is followed, and a push handed in by the test
function messaging() {
  const heard = new Set()
  let refuse = true
  return {
    heard,
    topics: new Set(),
    async subscribe(topic) {
      if (refuse) throw new Error((refuse = false) || 'SERVICE_NOT_AVAILABLE')
      this.topics.add(topic)
    },
    unsubscribe: async function (topic) {
      this.topics.delete(topic)
    },
    on: (event, fn) => heard.add(fn) && (() => heard.delete(fn)),
    push: (payload) => heard.forEach((fn) => fn(payload))
  }
}

test('with a messaging service the UI follows your topics, and a push about new rows opens its context to fetch them', async (t) => {
  const push = messaging()
  const { server, me, errors, testnet } = await served(t, { handles: { idle: 1 } }, { push })
  const alice = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const room = await real.open(alice.team, { name: 'clinic' })
  const mine = await open(me.team, { invite: await real.invite(room) })
  const { topic } = (await get(mine.status)).data
  await waitFor(() => errors.length === 1 && push.topics.has(topic))
  t.pass('a subscribe that fails is heard, and tried again at the next change')

  // alice writes while this device is off the network, and its context closes before it is back: the push is news
  const inWorker = () => server.me.shared.contexts.find((ctx) => ctx.id === mine.id)
  const { network } = server.me.device
  await network.suspend()
  await real.put(room.messages, { text: 'wake up' })
  const about = { roomKey: room.database.key, extra: Buffer.from('messages') }
  const payload = encode(await createNotification(room.database.bee.local, about))
  await close(mine)
  await close(await open(me.team, { name: 'other' }))
  await waitFor(() => !inWorker())
  await network.resume()
  await waitFor(() => network.state(room.database.discoveryKey) === null)
  t.is(push.topics.size, 2, 'closed and off the network, both are still followed')

  push.push(payload)
  await waitFor(async () => inWorker() && (await real.get(inWorker().messages)).data.length === 1)
  t.pass('the push opened it in the worker, and the row arrived')
  await waitFor(() => !server.held.has(mine.id))
  t.pass('held by nothing once woken')

  const ui = clientOf(me)
  const asked = []
  const { verb } = ui
  ui.verb = (ctx, name, args) => verb.call(ui, ctx, name, args, asked.push(name))
  push.push(payload)
  push.push(Buffer.from('no push at all'))
  for (let i = 0; i < 3; i++) await get(me.status)
  t.absent(
    asked.includes('open'),
    'a push about rows this device has, or one that is none, opens nothing'
  )
  ui.verb = verb

  await suspend(me)
  push.push(payload)
  for (let i = 0; i < 3; i++) await get(me.status)
  t.is(errors.length, 1, 'a push while you are suspended is left to the OS')
  await resume(me)

  await leave(await open(me.team, { id: mine.id }))
  await waitFor(() => !push.topics.has(topic))
  t.pass('left, its topic is followed no more')
  await close(me)
  t.is(push.heard.size, 0, 'and the UI closed, it hears the service no more')
  await real.close(alice)
})

test('with a messaging service, a UI that becomes another you follows your topics and no more the ones it had', async (t) => {
  const push = messaging()
  await push.subscribe('spent').catch(() => {})
  const { me, testnet } = await served(t, {}, { push })
  const before = await open(me.team, { name: 'before' })
  const { topic } = (await get(before.status)).data
  await waitFor(() => push.topics.has(topic))
  t.pass('followed')
  const phone = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const linking = cero.switch(me, { invite: await real.invite(phone) })
  const asked = async () => (await real.get(phone.requests, { status: STATUS.ASKING })).data[0]
  await real.accept(phone, await waitFor(asked))
  const you = await linking
  await waitFor(() => !push.topics.has(topic))
  t.pass('the topic of the one it was is followed no more')
  const after = await open(you.team, { name: 'after' })
  const next = (await get(after.status)).data.topic
  await waitFor(() => push.topics.has(next))
  t.alike([...push.topics], [next], 'and the ones of the one it is now are')
  await real.close(phone)
})

test('peek and retries share a single pipe and never create a device', async (t) => {
  const testnet = await makeTestnet(t)
  const { server, mine } = await worker(t, testnet, await t.tmp())
  const wrong = { ...spec, meta: { ...spec.meta, signature: 'other' } }
  await t.exception(client.cero.peek(mine, wrong), /spec mismatch/)
  await t.exception(client.cero(mine, wrong), /spec mismatch/)
  t.is(await client.cero.peek(mine, spec), null)
  const listeners = mine.listenerCount('data')
  for (let i = 0; i < 3; i++) {
    await t.exception(client.cero(mine, spec, { phrase: 'not a phrase' }))
    t.is(await client.peek(mine, spec), null)
    t.is(mine.listenerCount('data'), listeners)
  }
  t.absent(server.me)
  const me = await client.cero(mine, spec)
  t.is(await client.cero.peek(mine, spec), 'ready')
  t.is(mine.listenerCount('data'), listeners)
  await close(me)
})

test('worker logging preserves background errors for the UI', async (t) => {
  const logs = []
  const { server, me, errors } = await served(t, { onlog: (entry) => logs.push(entry) })
  await waitFor(() => server.errors.size)
  server.me.onerror(Object.assign(new Error('private detail'), { code: 'TIMEOUT' }))
  await waitFor(() => errors.length)
  t.is(errors[0].message, 'private detail')
  t.is(errors[0].code, 'TIMEOUT')
  await t.exception(put(me.messages, { typo: 'private detail' }), /INVALID/)
  await close(me)
  t.alike(
    logs.filter((e) => e.level === 'warn').map((e) => e.code),
    ['TIMEOUT', 'INVALID']
  )
  t.absent(JSON.stringify(logs).includes('private detail'))
})

test('worker diagnostics reach the UI from startup and stay out of other handles', async (t) => {
  const errors = []
  const initial = Object.assign(new Error('startup warning'), { code: 'TIMEOUT' })
  const opts = {
    logs: 8,
    extensions: [
      {
        setup(me) {
          me.onerror(initial)
        }
      }
    ]
  }
  const { me, server } = await served(t, opts, { onerror: (err) => errors.push(err) })
  await waitFor(() => errors.length)
  t.alike(
    [errors[0].level, errors[0].code, errors[0].message],
    ['warn', 'TIMEOUT', 'startup warning']
  )
  const room = await open(me.team, { name: 'test' })
  t.absent(room.logs)
  const seen = []
  const stream = watch(me.logs, { level: 'critical', changes: true })
  stream.on('data', (item) => seen.push(item))
  await waitFor(() => seen.length)
  t.is(seen[0].size, 0)
  server.me.onerror(Object.assign(new Error('private'), { fatal: true, code: 'SECRET' }))
  await waitFor(() => seen.length === 2 && errors.length === 2)
  t.alike([errors[1].level, errors[1].message, errors[1].fatal], ['critical', 'private', true])
  t.alike(seen[1].changes, [{ prev: null, next: seen[1].data[0] }])
  t.alike(seen[1].data, (await get(me.logs, { level: 'critical' })).data)
  t.absent(JSON.stringify(seen).includes('private'))
  t.is(seen[1].data[0].code, 'UNKNOWN')
  const denied = await put(room.notes, { typo: 'sensitive' }).catch((err) => err)
  t.alike([denied.code, denied.level], ['INVALID', 'warn'])
  const off = cero.hook(server.me.messages, { before: () => false })
  const refused = await put(me.messages, { text: 'blocked' }).catch((err) => err)
  off()
  t.alike([refused.code, refused.level, refused.rule], ['REFUSED', 'warn', 'hook'])
  t.is(errors.length, 2, 'an expected rejection only rejects the call')
  const invalid = watch(me.logs, { typo: true })
  const err = await new Promise((resolve) => invalid.on('error', resolve))
  t.alike([err.code, err.level], ['INVALID', 'warn'])
  stream.destroy()
  await close(me)
})

test('worker stacks stay on errors and never enter log events or history', async (t) => {
  const { LOGS } = client.cero
  t.is(LOGS, cero.LOGS)
  t.ok(Object.isFrozen(LOGS))
  const logs = []
  const secret = 'phrase invite=secret-token /users/private/store secret-key'
  const fault = Object.assign(new Error(secret), {
    code: secret,
    stack: 'worker at ' + secret,
    fatal: true
  })
  const extensions = [
    {
      setup() {
        throw fault
      }
    }
  ]
  const testnet = await makeTestnet(t)
  const options = { extensions, logs: 10, onlog: (entry) => logs.push(entry) }
  const { server, mine } = await worker(t, testnet, await t.tmp(), options)
  const errors = []
  const onerror = (err) => errors.push(err)
  const boot = await client.cero(mine, spec, { onerror }).catch((err) => err)
  t.is(boot.stack, fault.stack)
  t.is(boot.level, LOGS.CRITICAL)
  extensions.length = 0
  const me = await client.cero(mine, spec, { onerror })
  t.alike(errors, [], 'a failed boot only rejects its caller')
  const getRow = server.me.database.get
  server.me.database.get = () => {
    throw fault
  }
  const read = await get(me.messages).catch((err) => err)
  server.me.database.get = getRow
  t.is(read.stack, fault.stack)
  t.is(read.level, LOGS.CRITICAL)
  await waitFor(() => errors.length)
  t.is(errors[0].stack, fault.stack)
  const store = server.me.logs.store
  const watchLogs = store.watch
  store.watch = () => {
    throw fault
  }
  const failed = watch(me.logs)
  const seen = await new Promise((resolve) => failed.on('error', resolve))
  store.watch = watchLogs
  t.is(seen.stack, fault.stack)
  t.is(seen.level, LOGS.CRITICAL)
  server.me.onerror(fault)
  const history = (await get(me.logs, { level: LOGS.CRITICAL })).data
  t.ok(history.length)
  for (const row of [...logs, ...history]) {
    t.absent('stack' in row || 'message' in row || JSON.stringify(row).includes(secret))
  }
  await close(me)
})

test('peek fails when the worker exits before answering', async (t) => {
  const [worker, ui] = pair()
  const opening = client.cero.peek(ui, spec)
  worker.destroy()
  await t.exception(opening)
})

test('from the UI: one read by id says where she stands: joined, removed and by whom, left, joined again', async (t) => {
  const { me, testnet } = await served(t)
  const opts = { bootstrap: testnet.bootstrap }
  const room = await open(me.team, { name: 'Builders' })
  const bob = await cero(await t.tmp(), spec, opts)
  const carol = await cero(await t.tmp(), spec, opts)
  await real.open(bob.team, { invite: await invite(room) })
  const hers = await real.open(carol.team, { invite: await invite(room) })
  const [b, c] = [bob.identity.id, carol.identity.id]
  const status = async (id) => (await get(room.members, id)).data?.status ?? null
  await waitFor(async () => (await get(room.members)).data.length === 3)
  t.alike([await status(b), await status('nobody')], [STATUS.IN, null], 'a member, a stranger')

  const owner = (await get(room.members, { role: 'owner' })).data[0].id
  await del(room.members, b)
  t.alike(
    (await get(room.members, b)).data,
    { id: b, status: STATUS.REMOVED, removedBy: owner },
    'one taken out, and by whom'
  )
  await real.leave(hers)
  await waitFor(async () => (await status(c)) === STATUS.LEFT)
  t.pass('one who left')
  await real.open(bob.team, { invite: await invite(room) })
  await waitFor(async () => (await status(b)) === STATUS.IN)
  t.pass('one let in again')
  await real.close(carol)
  await real.close(bob)
})
