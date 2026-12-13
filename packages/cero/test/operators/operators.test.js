import test from 'brittle'
import fs from 'fs'
import path from 'path'
import b4a from 'b4a'
import c from 'compact-encoding'
import AbortController from 'bare-abort-controller'
import { Readable } from 'streamx'
import { Identity, Storage } from '@cero-base/core'
import { makeMockBluetooth } from 'ble-swarm/mock.js'
import { cero, peek, address, link, restore } from '../../src/index.js'
import { Context } from '../../src/contexts/context.js'
import { PrivateContext } from '../../src/contexts/private.js'
import { Device } from '../../src/lib/device.js'
import { Mail } from '../../src/lib/mail.js'
import * as verbs from '../../src/operators/index.js'
import { create } from '../../src/operators/create.js'
const operators = { ...verbs, peek, address }
const { put, set, del, call, get, watch, after, suspend, resume, close, open } = operators
const { invite, accept, deny, revoke, cancel, leave, inbox, send, before } = operators
const { phrase, nearby } = operators
import {
  device,
  makeTestnet,
  admit,
  randomTopic,
  waitFor,
  unbuilt,
  spec,
  joined,
  member,
  second
} from '../utils.js'

const data = ['put', 'set', 'del', 'call', 'get', 'watch', 'tx', 'supports', 'before', 'after']
const lifecycle = ['open', 'close', 'suspend', 'resume']
const tasks = ['link', 'restore', 'leave']
const others = [
  ...['invite', 'accept', 'deny', 'revoke', 'cancel', 'rotate'],
  ...['activate', 'nearby', 'phrase', 'peek'],
  ...['address', 'send', 'inbox', 'receive']
]

const lines = ['dial', 'end', 'share', 'unshare', 'mute']

const api = [...data, ...lifecycle, ...tasks, ...others, ...lines]
const built = [
  ...lines,
  ...['put', 'set', 'del', 'call', 'get', 'watch'],
  ...['open', 'close', 'suspend', 'resume'],
  ...['invite', 'accept', 'deny', 'revoke', 'cancel', 'leave'],
  ...['rotate', 'activate', 'nearby', 'phrase', 'link', 'restore', 'peek'],
  ...['address', 'send', 'inbox', 'receive'],
  ...['tx', 'before', 'after', 'supports']
]

test('every operator flat on cero is there, and no other', (t) => {
  t.alike(Object.keys(operators).sort(), api.sort())
})

test('built so far; every other one says UNSUPPORTED until it moves onto that list', (t) => {
  t.alike(unbuilt(operators).sort(), api.filter((name) => !built.includes(name)).sort())
})

test('a context on the real Core: you write to your database, and it replicates', async (t) => {
  const testnet = await makeTestnet(t)
  const topic = randomTopic()

  const a = await device(t, testnet, 'alice', { topic })
  const { key, encryptionKey } = a.db
  const b = await device(t, testnet, 'bob', { topic, key, encryptionKey })
  await admit(a.db, b.db)

  await put(a.ctx.messages, { text: 'hi' })
  t.is((await get(a.ctx.messages)).data[0].text, 'hi', 'in your database at once')

  await waitFor(async () => (await get(b.ctx.messages)).data.length === 1)
  t.is((await get(b.ctx.messages)).data[0].text, 'hi', 'and on the other end, with nothing called')

  await put(b.ctx.messages, { text: 'hi back' })
  await waitFor(async () => (await get(a.ctx.messages)).data.length === 2)
  t.pass('the same the other way')
})

test('lifecycle on the real Core: each moment reaches the network and the database', async (t) => {
  const said = []
  const ontrace = (line) => said.push(line.what)
  const { ctx, db, network } = await device(t, await makeTestnet(t), 'alice', { ontrace })

  await suspend(ctx)
  t.ok(network.suspended, 'suspended')
  await resume(ctx)
  t.absent(network.suspended, 'resumed')
  await put(ctx.messages, { text: 'after a resume' })

  await close(ctx)
  t.ok(db.closed, 'the database closed')
  t.ok(network.closed, 'the network closed')
  t.alike(said, ['open', 'suspend', 'resume', 'written', 'close'])
})

test('trace: a write says one line, written or failed with its code, and never holds the row', async (t) => {
  const lines = []
  const ontrace = (line) => lines.push(line)
  const { ctx } = await device(t, await makeTestnet(t), 'alice', { ontrace })

  await put(ctx.messages, { text: 'a secret' })
  operators.before(ctx.messages, () => false)
  await t.exception(put(ctx.messages, { text: 'a secret' }))

  t.alike(lines[1], { what: 'written', context: 'alice', ref: 'messages' })
  t.is(lines[2].what, 'failed')
  t.is(typeof lines[2].code, 'string', 'the error code: ' + lines[2].code)
  t.absent(JSON.stringify(lines).includes('a secret'), 'no line holds a row')
})

test('reads and watches capture the requested search fields', async (t) => {
  const { ctx } = await device(t, await makeTestnet(t), 'alice')
  await put(ctx.messages, { id: 'a', text: 'match' })
  const fields = ['text']
  const reading = get(ctx.messages, { fields, search: 'match' })
  const stream = watch(ctx.messages, { fields, search: 'match', changes: true })
  t.teardown(() => stream.destroy())
  fields[0] = 'id'
  t.is((await reading).data[0]?.id, 'a')
  const { value } = await stream[Symbol.asyncIterator]().next()
  t.is(value.data[0]?.id, 'a')
  t.alike(value.changes, [{ prev: null, next: value.data[0] }])
})

test('a watch keeps the device key supplied before opening its source', async (t) => {
  const { ctx } = await device(t, await makeTestnet(t), 'alice')
  const [row] = (await get(ctx.devices)).data
  const key = b4a.from(row.key)
  const stream = watch(ctx.devices, { key })
  t.teardown(() => stream.destroy())
  key.fill(0)
  const { value } = await stream[Symbol.asyncIterator]().next()
  t.alike(value.data, [row])
})

test('set changes a row, del takes it out, and a watch is told each time', async (t) => {
  const { ctx } = await device(t, await makeTestnet(t), 'alice')

  const seen = []
  const stream = watch(ctx.messages)
  stream.on('data', ({ data }) => seen.push(data.map((row) => row.text)))

  const { data: row } = await put(ctx.messages, { text: 'hi' })
  await set(ctx.messages, { id: row.id, text: 'hi again' })
  t.is((await get(ctx.messages, row.id)).data.text, 'hi again')
  await waitFor(() => seen.some((texts) => texts.includes('hi again')))

  await del(ctx.messages, row.id)
  t.is((await get(ctx.messages, row.id)).data, null)
  await waitFor(() => seen.at(-1).length === 0)

  stream.destroy()
})

test('inbox: fn gets what was sealed for the address, with who sent it; anything else is dropped', async (t) => {
  const identity = new Identity()
  await identity.ready()
  const secret = Buffer.alloc(32, 3)
  let closed = false
  const mailbox = {
    receive(key, onmessage) {
      this.deliver = onmessage
      return { close: () => (closed = true) }
    }
  }
  const me = new Context('me', { entry: { me: { device: { mail: new Mail(mailbox) } } }, identity })

  const got = []
  const stop = inbox(me, secret, (data, from) => got.push({ data, from }))
  t.is(await mailbox.deliver(Buffer.from('not sealed by anyone')), false, 'dropped')
  await mailbox.deliver(sealed(identity, secret, { text: 'hi' }))

  t.alike(got[0].data, { text: 'hi' })
  t.alike(Object.keys(got[0].from), ['id', 'from', 'device'])
  t.is(got[0].from.from, identity.id, 'signed by the sender')
  stop()
  t.ok(closed, 'its stop ends it')
})

test('send: what is not an address says so', async (t) => {
  const mail = new Mail({})
  const identity = new Identity()
  await identity.ready()
  const me = new Context('me', { entry: { me: { device: { mail } } }, identity })
  t.exception(() => send(me, 'not an address', 'hi'), /INVALID: 'not an address' is not an address/)
})

test('a watch read slowly hands over fewer items than there were writes, the newest last, and no change is lost', async (t) => {
  const { ctx } = await device(t, await makeTestnet(t), 'alice')
  const stream = watch(ctx.messages, { changes: true })
  const reader = stream[Symbol.asyncIterator]()
  const first = (await reader.next()).value
  t.alike([first.data.length, first.reset], [0, true], 'the list as it stands first')

  const written = Array.from({ length: 40 }, (_, i) => 'text ' + i)
  for (const text of written) await put(ctx.messages, { text })
  await waitFor(async () => (await get(ctx.messages)).data.length === 40)
  const items = []
  while (items.at(-1)?.data.length !== 40) items.push((await reader.next()).value)
  t.ok(items.length < 40, 'it was not reading: ' + items.length + ' items for 40 writes')
  const texts = items.flatMap((item) => item.changes.map(({ next }) => next.text))
  t.alike(texts.sort(), written.sort(), 'and every change is in one of them, once')
  stream.destroy()
})

test('hooks: one write builds the context its hooks share, and only once one reads it', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const over = me.over
  let built = 0
  me.over = (database) => {
    if ('row' in database) built++
    return over.call(me, database)
  }
  const off = before(me.messages, (hook) => hook.row.text !== 'no')
  await put(me.messages, { text: 'one' })
  off()
  t.is(built, 0, 'a hook that never reads its context builds none')

  const given = new Map()
  const read = (hook, ctx) => {
    given.set(hook, [...(given.get(hook) ?? []), ctx])
    return ctx.messages.name === 'messages'
  }
  before(me.messages, read)
  before(me.messages, read)
  await put(me.messages, { text: 'two' })
  const shared = [...given.values()].every((all) => all.every((ctx) => ctx === all[0]))
  t.ok(shared, 'the hooks of one write get one context')
  t.is(built, given.size, 'built once for each write its hooks read')
  delete me.over
  await close(me)
})

test('a signal ends a watch and takes a hook off', async (t) => {
  const { ctx } = await device(t, await makeTestnet(t), 'alice')
  const stop = new AbortController()
  const stream = watch(ctx.messages, {}, { signal: stop.signal })
  let refused = 0
  before(ctx.messages, () => ++refused && false, { signal: stop.signal })
  await t.exception(put(ctx.messages, { text: 'refused' }), /REFUSED/)

  stop.abort()
  await new Promise((resolve) => stream.once('close', resolve))
  t.pass('the watch ended')
  await put(ctx.messages, { text: 'lands' })
  t.is(refused, 1, 'and the hook is off')

  before(ctx.messages, () => false, { signal: stop.signal })
  await put(ctx.messages, { text: 'lands too' })
  t.pass('a hook given a signal aborted already is never on')
})

test('before can refuse a write, after sees it, and a tx lands its writes together', async (t) => {
  const { ctx } = await device(t, await makeTestnet(t), 'alice')

  const called = []
  const off = operators.before(ctx.messages, (hook) => {
    called.push(hook.name)
    return hook.row.text !== 'no'
  })
  const seen = []
  operators.after(ctx.messages, (hook) => {
    seen.push(hook.row.text)
  })

  await t.exception(put(ctx.messages, { text: 'no' }), /REFUSED/, 'before refused it')
  await put(ctx.messages, { text: 'yes' })
  t.ok(
    seen.includes('yes') && !seen.includes('no'),
    'after saw the one that landed, never the refused one'
  )

  await set(ctx.profile, { name: 'Alice' })
  t.absent(called.includes('profile'), 'a hook on messages is never called for another table')

  off()
  await put(ctx.messages, { text: 'no' })
  t.is((await get(ctx.messages)).data.length, 2, 'with before gone, it lands')

  await operators.tx(ctx, async (batch) => {
    await put(batch.messages, { text: 'one' })
    await put(batch.messages, { text: 'two' })
    t.is((await get(ctx.messages)).data.length, 2, 'nothing lands before the batch ends')
  })
  t.is((await get(ctx.messages)).data.length, 4, 'then both land together')
})

test('hooks: a before that changes the row decides what lands, the same for everyone in it', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)
  const shout = (hook) => {
    hook.row.text = hook.row.text.toUpperCase()
  }
  before(room.messages, shout)
  before(theirs.messages, shout)

  const { data: sent } = await put(room.messages, { text: 'hi' })
  const hers = (await get(room.messages, sent.id)).data
  const his = await waitFor(async () => (await get(theirs.messages, sent.id)).data)
  t.is(hers.text, 'HI', 'the hook decides what lands')
  t.alike(his, hers, 'the same row for everyone')
  await close(bob)
  await close(alice)
})

test('hooks: an after writes a row of its own through its context, the same for everyone in it', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)
  const note = (hook, ctx) => put(ctx.notes, { id: 'n-' + hook.row.id, text: hook.row.text })
  after(room.messages, note)
  after(theirs.messages, note)

  const { data: row } = await put(room.messages, { text: 'hello' })
  const hers = await waitFor(async () => (await get(room.notes, 'n-' + row.id)).data)
  const his = await waitFor(async () => (await get(theirs.notes, 'n-' + row.id)).data)
  t.is(hers.text, 'hello', 'the hook wrote the row')
  t.alike(his, hers, 'the same row for everyone')
  await close(bob)
  await close(alice)
})

test('hooks: a before refuses a del and the row stays; several on one table all run; a read inside sees it as it stands', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })

  before(me.tasks, (hook) => hook.op !== 'del')
  const { data: kept } = await put(me.tasks, { text: 'keep' })
  await t.exception(del(me.tasks, kept.id), /REFUSED/)
  t.ok((await get(me.tasks, kept.id)).data, 'the row stays')

  const ran = []
  const offs = ['a', 'b'].map((who) => after(me.messages, () => ran.push(who)))
  let had = null
  before(me.messages, async (hook, ctx) => {
    had = (await get(ctx.messages)).data.length
  })
  const count = (who) => ran.filter((name) => name === who).length
  await put(me.messages, { text: 'one' })
  await waitFor(() => count('a') && count('b'))
  t.pass('every hook on the table ran')
  t.is(had, 0, 'a read inside sees the table before this write')
  offs[0]()
  const [as, bs] = [count('a'), count('b')]
  await put(me.messages, { text: 'two' })
  await waitFor(() => count('b') > bs)
  t.is(count('a'), as, 'one taken off runs no more')
  t.is(had, 1, 'and each write reads it as it then stands')
  await close(me)
})

test('a hook on a type runs in every shared context of it: open already, made after, and no more once taken off', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const first = await open(me.team, { name: 'one' })

  const off = before(me.team.messages, (hook) => hook.row.text !== 'no')
  await t.exception(put(first.messages, { text: 'no' }), /REFUSED/, 'in one open already')
  const second = await open(me.team, { name: 'two' })
  await t.exception(put(second.messages, { text: 'no' }), /REFUSED/, 'in one made after')
  await put(second.messages, { text: 'yes' })
  await put(first.notes, { text: 'no' })
  t.pass('and on no other table')

  off()
  await put(first.messages, { text: 'no' })
  await put(second.messages, { text: 'no' })
  t.pass('taken off, it refuses nothing')
  await close(me)
})

test('a hook as the guides write it: one argument, with the reads and writes of its write', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  after(me.team.messages, async ({ op, row, memberId, get, put }) => {
    if (op === 'del') return
    const { data } = await get(me.team.messages)
    return put(me.team.notes, { id: memberId, text: `${row.text} ${data.length}` })
  })
  const team = await open(me.team, { name: 'one' })
  await put(team.messages, { text: 'hi' })
  const { data } = await get(team.notes, me.identity.id)
  t.is(data?.text, 'hi 1', 'the row it wrote, under who wrote the message, counting that message')
  await close(me)
})

test('hooks: a rule on files sees a file added, as a put, and taken out; a before refuses one', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const seen = new Set()
  after(me.files, ({ op, name, id }) => {
    seen.add(`${op} ${name} ${id}`)
  })
  const { data: file } = await put(me.files, { data: b4a.from('a'), type: 'text/plain' })
  await del(me.files, file.id)
  await waitFor(() => seen.size === 2)
  t.alike([...seen], ['put files ' + file.id, 'del files ' + file.id])

  before(me.files, () => false)
  await t.exception(put(me.files, { data: b4a.from('b'), type: 'text/plain' }), /REFUSED/)
  t.is((await get(me.files)).data.length, 0, 'nothing was added')
  await close(me)
})

test('hooks: a rule on the files of a type reaches every shared context of it, which opens and writes', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  before(me.team.files, ({ op, row }) => op === 'del' || row.name !== 'no')
  const team = await open(me.team, { name: 'one' })
  const file = (name) => put(team.files, { data: b4a.from(name), type: 'text/plain', name })
  await t.exception(file('no'), /REFUSED/)
  t.is((await file('yes')).data.name, 'yes')
  await close(me)
})

test('hooks: status, nearby and topics are never written, so a rule on them is INVALID', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  for (const ref of [me.status, me.nearby, me.topics, me.team.status]) {
    t.exception(() => before(ref, () => false), /INVALID/, 'before on ' + ref.name)
    t.exception(() => after(ref, () => {}), /INVALID/, 'after on ' + ref.name)
  }
  const team = await open(me.team, { name: 'one' })
  t.ok((await get(team.status)).data, 'and a handle of the type opens')
  await close(me)
})

test('status: where you stand in a context, read and watched as its one row', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)
  const { data } = await get(theirs.status)
  t.is(data.role, 'member', 'your role')
  t.ok(data.writable, 'whether this device can write')
  t.alike([data.epoch, data.behind, data.suspended], [0, 0, false])
  t.is(typeof data.topic, 'string', 'a shared context says its topic')
  const mine = (await get(bob.status)).data
  t.is(mine.role, 'owner', 'you own what is yours')
  t.absent('topic' in mine, 'which has no topic')

  const seen = []
  const stream = watch(theirs.status)
  stream.on('data', (item) => seen.push(item.data))
  await operators.rotate(room)
  await waitFor(() => seen.some((row) => row.epoch === 1))
  t.pass('a rotation shows as its epoch')
  await suspend(bob)
  await waitFor(() => seen.at(-1).suspended)
  await resume(bob)
  await waitFor(() => !seen.at(-1).suspended)
  t.pass('and your suspend shows in each context')
  stream.destroy()
  await close(bob)
  await close(alice)
})

test('tx: its writes land together, or none do when one is refused; fn takes the batch', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const room = await open(me.team, { name: 'Builders' })
  before(room.notes, (hook) => hook.row.text !== 'no')
  const batch = (note) =>
    operators.tx(room, async (tx) => {
      await put(tx.messages, { text: 'hi' })
      await put(tx.notes, { text: note })
      return note
    })

  await t.exception(batch('no'), /REFUSED/)
  t.is((await get(room.messages)).data.length, 0, 'the refused note took the message with it')
  t.is(await batch('yes'), 'yes', 'it gives back what fn returns')
  t.is((await get(room.messages)).data.length, 1)
  t.is((await get(room.notes)).data.length, 1)
  await t.exception(
    operators.tx(room, async () => {}),
    /fn takes the batch/
  )
  await close(me)
})

test('open takes nothing or a name to make one, an id, or an invite, and nothing else', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const wrong = [
    { id: undefined },
    { nmae: 'typo' },
    { name: 'a', id: 'b' },
    { invite: 5 },
    null,
    42
  ]
  for (const arg of wrong) {
    await t.exception(open(me.team, arg), /INVALID/, JSON.stringify(arg))
  }
  t.is((await get(me.team)).data.length, 0, 'nothing was made')
  t.ok((await open(me.team, { name: 'real' })).id, 'a name makes one')
  t.ok((await open(me.team)).id, 'and so does nothing at all')
  await close(me)
})

test('by id, a shared context of another type is not opened, and not read through that type', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, maxIdleOpen: 0 })
  const team = await open(me.team, { name: 'Builders' })

  await t.exception(open(me.group, { id: team.id }), /INVALID/, 'while it is open')
  await close(team)
  await t.exception(open(me.group, { id: team.id }), /INVALID/, 'once it closed')
  t.is((await get(me.group, team.id)).data, null, 'read through another type, it is not there')
  t.is((await get(me.team, team.id)).data.id, team.id, 'its own type reads it')
  t.is((await open(me.team, { id: team.id })).id, team.id, 'and opens it')
  await close(me)
})

test('supports: what this context has turned on, and a field the app does not have', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })

  t.is(await operators.supports(me.messages), true, 'a table it has')
  t.is(await operators.supports(me.messages, 'text'), true, 'a field it has')
  await t.exception(
    operators.supports(me.messages, 'nothing'),
    /UNKNOWN/,
    'a field it does not have'
  )

  await operators.close(me)
})

test('joining a room: Bob asks with its invite, Alice lets him in, and both write in it', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const bob = await cero(await t.tmp(), spec, opts)

  const room = await open(alice.team, { name: 'Builders' })
  await put(room.messages, { text: 'hi from Alice' })
  const code = await invite(room, { confirm: true })

  const joining = open(bob.team, { invite: code })
  const request = await waitFor(async () => (await get(room.requests, { admitted: false })).data[0])
  await accept(room, request)
  const joined = await joining

  t.is(joined.id, room.id, 'the same room')
  t.is((await get(bob.handles, room.id)).data.state, 'in', 'in his list')
  await waitFor(async () => (await get(joined.messages)).data.length === 1)
  await put(joined.messages, { text: 'hi from Bob' })
  await waitFor(async () => (await get(room.messages)).data.length === 2)
  t.pass('what one writes, the other has')

  await close(bob)
  await close(alice)
})

test('a join reads asking until it is answered, joining once the keys arrive, and in once this device is seated', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const bob = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const states = []
  const stream = watch(bob.handles, room.id)
  stream.on('data', ({ data }) => data && states.at(-1) !== data.state && states.push(data.state))

  const joining = open(bob.team, { invite: await invite(room, { confirm: true }) })
  const asked = async () => (await get(room.requests, { admitted: false })).data[0]
  await accept(room, await waitFor(asked))
  await joining
  await waitFor(() => states.at(-1) === 'in')
  t.alike(states, ['asking', 'joining', 'in'])
  stream.destroy()
  await close(bob)
  await close(alice)
})

test('a join survives a kill: Bob asks, his app closes, Alice lets him in, his next launch finishes it', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const code = await invite(room, { confirm: true })

  const dir = await t.tmp()
  const bob = await cero(dir, spec, opts)
  const asking = open(bob.team, { invite: code })
  asking.catch(() => {})
  const request = await waitFor(async () => (await get(room.requests, { admitted: false })).data[0])
  t.ok((await bob.device.storage.get('joins', room.id)).data, 'his join is kept')
  const pending = (await get(bob.team, { state: 'asking' })).data.map((row) => row.id)
  t.alike(pending, [room.id], 'and listed as asking, for every device of his to read')

  await close(bob)
  await accept(room, request)

  const again = await cero(dir, spec, opts)
  const joined = await open(again.team, { invite: code })
  t.is(joined.id, room.id, 'the join he asked for before the kill')
  t.is((await get(again.handles, room.id)).data.state, 'in', 'his list says in')
  await put(joined.messages, { text: 'back, and in' })
  await waitFor(async () => (await get(room.messages)).data.length === 1)

  await close(again)
  await close(alice)
})

test('an invite to a room you are in already opens it, without asking again', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)

  const again = await open(bob.team, { invite: await invite(room) })
  t.is(again, theirs, 'the same room, open')

  await close(again)
  await close(bob)
  await close(alice)
})

test('a join nobody answers holds up no other: each room is its own scope', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const bob = await cero(await t.tmp(), spec, opts)
  const quiet = await open(alice.team, { name: 'Quiet' })
  const busy = await open(alice.team, { name: 'Busy' })

  const waiting = open(bob.team, { invite: await invite(quiet, { confirm: true }) })
  waiting.catch(() => {})
  await waitFor(async () => (await get(quiet.requests, { admitted: false })).data[0])
  const joining = open(bob.team, { invite: await invite(busy, { confirm: true }) })
  await accept(
    busy,
    await waitFor(async () => (await get(busy.requests, { admitted: false })).data[0])
  )
  t.is((await joining).id, busy.id, 'in Busy, while Quiet has not answered')

  await close(bob)
  await close(alice)
})

test('two invites to one shared context, asked at once, are one join: each open gets the one context, seated once', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const bob = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const codes = [await invite(room), await invite(room)]

  const asking = [open(bob.team, codes[0]), open(bob.team, { invite: codes[1] })]
  const [one, two] = await Promise.all(asking)
  t.is(one, two, 'the one context')
  await put(one.messages, { text: 'hi' })
  await waitFor(async () => (await get(room.messages)).data.length === 1)
  const his = (await get(room.devices)).data.filter((device) => device.memberId === bob.identity.id)
  t.is(his.length, 1, 'and his device sits in it once')
  await waitFor(async () => (await get(room.requests)).data.length === 0)
  t.is((await get(room.invites)).data.length, 1, 'one invite is spent, the other still stands')
  await close(bob)
  await close(alice)
})

test('cancel: a join nobody has answered is given up, and your list says cancelled', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const bob = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const code = await invite(room, { confirm: true })

  const joining = open(bob.team, { invite: code })
  await waitFor(async () => (await get(room.requests, { admitted: false })).data[0])
  t.is(await cancel(bob, code), true, 'given up')
  await t.exception(joining, /CANCELLED/, 'his open hears it')
  t.is((await get(bob.handles, room.id)).data.state, 'cancelled', 'his list says cancelled')
  t.alike((await get(bob.team)).data, [], 'and it is not among the ones he is in')
  t.absent((await bob.device.storage.get('joins', room.id)).data, 'its join is forgotten')
  t.is(await cancel(bob, code), false, 'and nothing left to cancel')

  await close(bob)
  await close(alice)
})

test('a context still opening is waited for: a read says the error of an open that fails, a watch of it ends', async (t) => {
  const database = { refs: { notes: {} }, ready: () => Promise.reject(new Error('no disk')) }
  const ctx = new Context('team', { database })
  const opening = ctx.ready()
  const stream = watch(ctx.notes)
  stream.on('error', (err) => t.fail(err.message))
  const ended = new Promise((resolve) => stream.once('close', resolve))

  await t.exception(get(ctx.notes), /no disk/)
  await t.exception(put(ctx.notes, { text: 'never' }), /no disk/)
  await t.exception(opening, /no disk/)
  await ended
  t.pass('the watch ended with no error of its own')
})

test('a link survives a kill: the laptop asks, its app dies, the phone lets it in, its next launch finishes it', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)

  const dir = await t.tmp()
  const me = new PrivateContext(new Device(dir, spec, opts), { invite: await invite(phone) })
  const opening = me.ready()
  const request = await waitFor(
    async () => (await get(phone.requests, { admitted: false })).data[0]
  )
  await me.device.mailbox.close()
  await t.exception(opening, /CLOSED/, 'the app dies while it waits')
  t.is(await peek(dir, spec), 'linking', 'its folder says it is on its way in')

  await accept(phone, request)
  const laptop = await cero(dir, spec, opts)
  t.is(laptop.identity.id, phone.identity.id, 'its next launch, with no invite, is you')
  await close(laptop)
  await close(phone)
})

test('leave: Bob leaves the room, Alice no longer has him, and it is on his list no more', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)

  // done once his removal is written: the rest is carried on by itself
  await leave(theirs)
  await waitFor(async () => !(await get(bob.handles, room.id)).data)
  t.pass('gone from his list')
  t.ok(theirs.closed, 'closed on his device')
  await t.exception(open(bob.team, { id: room.id }), /UNKNOWN/, 'and it opens no more')

  await close(bob)
  await waitFor(async () => (await get(room.members, bob.identity.id)).data?.state === 'left')
  t.pass('out of its members, though his app closed right after')
  await close(alice)
})

test('leave: its task is saved before anything of it is written, so a kill in between is finished at the next launch', async (t) => {
  const { alice, bob, room, theirs: mine } = await joined(t)

  const order = []
  const { tasks } = bob.device
  const save = tasks._save.bind(tasks)
  tasks._save = (...args) => order.push('task') && save(...args)
  const stream = watch(bob.handles, room.id)
  stream.on('data', ({ data }) => {
    if (data?.state === 'leaving' && !order.includes('leaving')) order.push('leaving')
  })
  await leave(mine)
  await waitFor(async () => !(await get(bob.handles, room.id)).data)
  t.alike(order, ['task', 'leaving'])
  stream.destroy()
  await close(bob)
  await close(alice)
})

test('rejoin: after a leave, a fresh invite lets you in again, listed and writing', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)
  await leave(theirs)
  await waitFor(async () => (await get(room.members, bob.identity.id)).data?.state !== 'joined')

  const back = await open(bob.team, { invite: await invite(room) })
  t.is(back.id, room.id, 'in again')
  t.is((await get(bob.handles, room.id)).data.state, 'in', 'and his list says in')
  await put(back.messages, { text: 'back' })
  await waitFor(async () => (await get(room.messages)).data.length === 1)
  t.pass('writing where the others read')
  await close(bob)
  await close(alice)
})

test('taken out by an owner, your list says removed and it closes; a fresh invite lets you back in to write', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)
  await del(room.members, bob.identity.id)
  await waitFor(async () => (await get(bob.handles, room.id)).data.state === 'removed')
  t.is((await get(bob.handles, room.id)).data.encryptionKey, null, 'with no key kept')
  t.ok((await get(theirs.members)).data.length, 'what he had stays read')

  const back = await open(bob.team, { invite: await invite(room) })
  t.ok(theirs.closed, 'the one he was taken out of closed as he came back')
  await put(back.messages, { text: 'back' })
  await waitFor(async () => (await get(room.messages)).data.length === 1)
  t.pass('let in again, and writing')
  await close(bob)
  await close(alice)
})

test('members: one read by id says where she stands: joined, removed and by whom, left, joined again; null for a stranger', async (t) => {
  const { alice, bob, room, opts } = await joined(t)
  const { me: carol, ctx: hers } = await member(t, room, opts)
  const state = async (ctx, id) => (await get(ctx.members, id)).data?.state ?? null
  t.is(await state(room, bob.identity.id), 'joined', 'a member')
  t.is(await state(room, 'nobody'), null, 'one who never was')

  const seen = []
  const watched = watch(room.members, bob.identity.id)
  watched.on('data', ({ data }) => seen.push(data?.state))
  await set(room.members, { id: carol.identity.id, role: 'admin' })
  await waitFor(async () => (await get(hers.members, carol.identity.id)).data.role === 'admin')
  await del(hers.members, bob.identity.id)
  const removed = { id: bob.identity.id, state: 'removed', by: carol.identity.id }
  t.alike((await get(hers.members, bob.identity.id)).data, removed, 'removed, and by whom')
  await waitFor(async () => (await state(room, bob.identity.id)) === 'removed')
  await waitFor(() => seen.at(-1) === 'removed')
  t.is(seen[0], 'joined', 'and so on the device of another, watched')
  watched.destroy()
  await leave(hers)
  await waitFor(async () => (await state(room, carol.identity.id)) === 'left')
  t.pass('one who left')

  await open(bob.team, { invite: await invite(room) })
  await waitFor(async () => (await state(room, bob.identity.id)) === 'joined')
  t.pass('let in again, a member')
  await close(carol)
  await close(bob)
  await close(alice)
})

test('rejoin: a join turned away does not hold up the next one', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const bob = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const asked = () => waitFor(async () => (await get(room.requests, { admitted: false })).data[0])

  const refused = open(bob.team, { invite: await invite(room, { confirm: true }) })
  refused.catch(() => {})
  await deny(room, await asked(), 'not now')
  await t.exception(refused, /DENIED/)
  const joining = open(bob.team, { invite: await invite(room, { confirm: true }) })
  await accept(room, await asked())
  t.is((await joining).id, room.id, 'the next invite lets him in')
  await close(bob)
  await close(alice)
})

test('an invite any number may use lets two people in at once', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const [alice, bob, carol] = await Promise.all(
    [1, 2, 3].map(async () => cero(await t.tmp(), spec, opts))
  )
  const room = await open(alice.team, { name: 'Builders' })
  const code = await invite(room, { reuse: true })

  const [his, hers] = await Promise.all([bob, carol].map((me) => open(me.team, { invite: code })))
  t.is(his.id, room.id, 'one is in')
  t.is(hers.id, room.id, 'and the other')
  await waitFor(async () => (await get(room.members)).data.length === 3)
  await Promise.all([alice, bob, carol].map(close))
})

test('any member answers an invite once the one who gave it is offline', async (t) => {
  const { alice, bob, room, theirs, opts } = await joined(t)
  const code = await invite(room)
  await waitFor(() => theirs.pair.serving)
  await close(alice)

  const carol = await cero(await t.tmp(), spec, opts)
  const hers = await open(carol.team, { invite: code })
  t.is(hers.id, room.id, 'let in while the one who invited is away')
  await waitFor(async () => (await get(theirs.members)).data.length === 3)
  await close(carol)
  await close(bob)
})

test('a removal rotates the key: the one taken out reads nothing written after, one who joins later reads it all', async (t) => {
  const { alice, bob, room, theirs, opts } = await joined(t)
  const { me: carol, ctx: hers } = await member(t, room, opts)
  const texts = async (ctx) => (await get(ctx.messages)).data.map((row) => row.text).sort()
  await put(room.messages, { text: 'before' })
  await waitFor(async () => (await texts(theirs)).length === 1 && (await texts(hers)).length === 1)

  await del(room.members, carol.identity.id)
  await waitFor(() => room.database.keyring.seq === 1)
  t.pass('the removal rotated the key by itself')
  await put(room.messages, { text: 'after' })
  await waitFor(async () => (await texts(theirs)).includes('after'))
  t.alike(await texts(hers), ['before'], 'the one taken out reads nothing written after')

  const late = await member(t, room, opts)
  await waitFor(async () => (await texts(late.ctx)).length === 2)
  t.pass('one who joins later reads it all')
  await Promise.all([late.me, carol, bob, alice].map(close))
})

test('an invite given before a rotation still lets someone in after it', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const bob = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const code = await invite(room)
  await operators.rotate(room)
  await put(room.messages, { text: 'after' })

  const theirs = await open(bob.team, { invite: code })
  await waitFor(async () => (await get(theirs.messages)).data.length === 1)
  t.pass('in, and reading what the new key wrote')
  await close(bob)
  await close(alice)
})

test('your second device, by phrase, reads a shared context past its rotation, through the epochs your list carries', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const room = await open(phone.team, { name: 'Builders' })
  const texts = async (ctx) => (await get(ctx.messages)).data.map((row) => row.text).sort()
  await put(room.messages, { text: 'pre' })
  await operators.rotate(room)
  await put(room.messages, { text: 'post' })

  const laptop = await cero(await t.tmp(), spec, { ...opts, phrase: await phrase(phone) })
  await waitFor(async () => (await get(laptop.team)).data.length === 1)
  const mine = await open(laptop.team, { id: room.id })
  await waitFor(async () => (await texts(mine)).length === 2)
  t.alike(await texts(mine), ['post', 'pre'], 'it reads what was sealed before it existed')

  await waitFor(() => mine.database.writable)
  await operators.rotate(room)
  await put(room.messages, { text: 'later' })
  await waitFor(async () => (await texts(mine)).includes('later'))
  t.pass('and, seated, reads on from the next rotation')
  await close(laptop)
  await close(phone)
})

test('revoke takes the id of an invite as its row has it, as well as the invite', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const bob = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const code = await invite(room, { ttl: 60000 })
  const [row] = (await get(room.invites)).data

  t.is(await revoke(room, row.id), true, 'revoked by its id')
  t.is(await revoke(room, code), false, 'and the invite finds nothing left')
  await t.exception(open(bob.team, { invite: code }), /DENIED/)
  await close(bob)
  await close(alice)
})

test('an operator on a context that closed says CLOSED', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  await close(me)
  await t.exception(get(me.messages), /CLOSED/)
  await t.exception(put(me.messages, { text: 'x' }), /CLOSED/)
})

test('leave: alone in a shared context, nobody is waited for: it is left at once', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const room = await open(me.team, { name: 'Builders' })

  await leave(room)
  await waitFor(async () => !(await get(me.handles, room.id)).data)
  t.pass('on your list no more, with no device to wait for')
  t.ok(room.closed, 'closed')
  await close(me)
})

test('the last owner cannot leave a room others are in', async (t) => {
  const { alice, bob, room } = await joined(t)

  await t.exception(leave(room), /INVALID: the last owner cannot leave/)
  t.absent(room.closed, 'nothing was done')
  t.is((await get(alice.handles, room.id)).data.state, 'in', 'her list still says in')

  await close(bob)
  await close(alice)
})

test('leave(me): this device leaves you and keeps nothing of you; your last device cannot', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)

  await t.exception(leave(phone), /INVALID: last device/)
  t.absent(phone.closed, 'and it is still open')

  const laptopDir = await t.tmp()
  const laptop = await second(phone, laptopDir, opts)
  await waitFor(async () => (await get(phone.devices)).data.length === 2)

  await leave(laptop)
  t.ok(laptop.closed, 'closed')
  t.absent(fs.existsSync(path.join(laptopDir, 'main')), 'nothing of you on it')
  await waitFor(async () => (await get(phone.devices)).data.length === 1)
  t.pass('and you no longer have it')
  await close(phone)
})

test('the leave step run again, as after a kill, still finishes', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const laptop = await second(phone, await t.tmp(), opts)
  await waitFor(async () => (await get(phone.devices)).data.length === 2)

  await laptop.device.tasks.operations.leave(laptop)
  await laptop.device.tasks.operations.leave(laptop)
  t.pass('the second run finds itself out already, and goes on')
  await close(laptop)
  await close(phone)
})

test('a create run again, as after a kill, makes the same room once', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const keys = [Identity.randomKeyPair().secretKey, Identity.randomBytes(32)]

  const id = await create(me, 'team', 'Builders', ...keys)
  t.is(await create(me, 'team', 'Builders', ...keys), id, 'the same room')
  t.is((await get(me.handles)).data.length, 1, 'listed once')

  await close(me)
})

test('inbox: what a sender sealed for this address gets in, and nothing else', async (t) => {
  const alice = new Identity()
  await alice.ready()
  const [secret, other] = [b4a.alloc(32, 1), b4a.alloc(32, 2)]
  const bytes = sealed(alice, secret, { text: 'hi' })

  const message = await unsealed(secret, bytes)
  t.alike(message.value, { text: 'hi' })
  t.is(message.from, alice.id, 'signed by its sender')

  t.is(await unsealed(secret, b4a.from('not sealed by anyone')), null, 'bytes nobody sealed')
  t.is(await unsealed(other, bytes), null, 'sealed for another address')
  const tampered = b4a.from(bytes)
  tampered[tampered.length - 1] ^= 1
  t.is(await unsealed(secret, tampered), null, 'changed on the way')

  const { id, data, proof } = c.decode(c.any, bytes)
  const shifted = c.encode(c.any, {
    id: b4a.concat([id, data.subarray(0, 1)]),
    data: data.subarray(1),
    proof
  })
  t.is(await unsealed(secret, shifted), null, 'the same signed bytes split another way')
})

// the bytes send hands a mailbox
function sealed(identity, secret, value) {
  let bytes = null
  const mailbox = { send: (to, sent) => (bytes = sent) }
  const mail = new Mail(mailbox)
  send(new Context('me', { entry: { me: { device: { mail } } }, identity }), address(secret), value)
  return bytes
}

// what inbox lets in of the bytes a mailbox hands it
async function unsealed(secret, bytes) {
  let read = null
  let message = null
  const mailbox = { receive: (key, onmessage) => (read = onmessage) && { close() {} } }
  const me = new Context('me', { entry: { me: { device: { mail: new Mail(mailbox) } } } })
  inbox(me, secret, (value, from) => {
    message = { value, ...from }
  })
  return (await read(bytes)) === false ? null : message
}

test('call: an action runs what its after hook does; with none, call says so. A single table has hooks too', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })

  await t.exception(call(me.ping, { text: 'hi' }), /INVALID/, 'nothing would run it')
  const pinged = []
  const off = after(me.ping, (hook) => {
    pinged.push(hook.row.text)
  })
  await call(me.ping, { text: 'hi' })
  await waitFor(() => pinged.length > 0)
  t.is(pinged[0], 'hi', 'its after hook ran it')
  off()

  const themes = []
  after(me.settings, (hook) => {
    themes.push(hook.row.theme)
  })
  await set(me.settings, { theme: 'dark' })
  await waitFor(() => themes.length > 0)
  t.is(themes[0], 'dark', 'a hook on a single table sees its set')

  await close(me)
})

test('deny: someone turned away hears DENIED, and their list says denied, with the reason', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const bob = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })

  const joining = t.exception(
    open(bob.team, { invite: await invite(room, { confirm: true }) }),
    /DENIED/
  )
  await deny(
    room,
    await waitFor(async () => (await get(room.requests, { admitted: false })).data[0]),
    'not now'
  )
  await joining
  const { state, reason, encryptionKey } = (await get(bob.handles, room.id)).data
  t.alike(
    [state, reason, encryptionKey],
    ['denied', 'not now', null],
    'listed as denied, with no key'
  )
  t.absent((await bob.device.storage.get('joins', room.id)).data, 'its join is forgotten')

  await close(bob)
  await close(alice)
})

test('revoke: an invite taken back lets nobody in', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const bob = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })

  const code = await invite(room)
  await revoke(room, code)
  await t.exception(open(bob.team, { invite: code }), /DENIED/)
  t.absent((await bob.device.storage.get('joins', room.id)).data, 'its join is forgotten')

  await close(bob)
  await close(alice)
})

test('a create cut by a kill finishes at the next launch, on you', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const dir = await t.tmp()
  const me = await cero(dir, spec, opts)

  me.device.tasks.suspend()
  open(me.team, { name: 'Builders' }).catch(() => {})
  await waitFor(async () => (await get(me.local['pending-tasks'])).data.length === 1)
  await close(me)

  const again = await cero(dir, spec, opts)
  await again.device.tasks.flush()
  t.is(
    (await get(again.handles)).data[0]?.name,
    'Builders',
    'the shared context it was making is in your list'
  )
  await close(again)
})

test('a verb called with nothing it can use rejects: none of them throws', async (t) => {
  const verbs = [
    'accept',
    'activate',
    'cancel',
    'close',
    'deny',
    'link',
    'nearby',
    'receive',
    'revoke'
  ]
  for (const name of [...verbs, 'rotate']) {
    let out = null
    let threw = false
    try {
      out = operators[name]()
    } catch {
      threw = true
    }
    t.absent(threw, name + ' does not throw')
    const rejected = await Promise.resolve(out).then(
      () => false,
      () => true
    )
    t.ok(rejected, name + ' rejects')
  }
})

test('a join found again at launch for one you are in under its invite ends at once and leaves nothing behind', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const dir = await t.tmp()
  const bob = await cero(dir, spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const code = await invite(room)
  await open(bob.team, { invite: code })
  const args = c.encode(c.any, [code, 'team'])
  const id = b4a.toString(c.encode(c.any, ['join', 'me', args]), 'hex')
  await put(bob.local['pending-tasks'], { id, op: 'join', scope: 'me', args })
  await close(bob)

  const errors = []
  const again = await cero(dir, spec, { ...opts, onerror: (err) => errors.push(err.code) })
  await again.device.tasks.flush()
  t.alike(errors, [], 'nothing is reported')
  t.alike((await get(again.local['pending-tasks'])).data, [], 'the task is done')
  t.alike((await get(again.local.joins)).data, [], 'and no join is left in progress')
  t.is((await get(again.handles, room.id)).data.state, 'in')
  await close(again)
  await close(alice)
})

test('a join under a new invite takes nothing an older one left on this device', async (t) => {
  const { alice, bob, room } = await joined(t)
  const old = (await get(bob.handles, room.id)).data.invite
  await del(room.members, bob.identity.id)
  await waitFor(async () => (await get(bob.handles, room.id)).data?.state === 'removed')
  await put(bob.local.joins, {
    ...Identity.randomKeyPair(),
    id: room.id,
    type: 'team',
    invite: old
  })

  const again = await open(bob.team, { invite: await invite(room) })
  t.is(again.id, room.id, 'in again')
  t.is((await get(bob.handles, room.id)).data.state, 'in')
  t.alike((await get(bob.local.joins)).data, [], 'and no join is left in progress')
  await close(bob)
  await close(alice)
})

test('a leave found at launch for a shared context no longer on your list ends quietly', async (t) => {
  const testnet = await makeTestnet(t)
  const dir = await t.tmp()
  const opts = { bootstrap: testnet.bootstrap }
  const me = await cero(dir, spec, opts)
  const args = c.encode(c.any, [])
  await put(me.local['pending-tasks'], { id: 'gone', op: 'leave', scope: 'z'.repeat(52), args })
  await close(me)

  const errors = []
  const again = await cero(dir, spec, { ...opts, onerror: (err) => errors.push(err) })
  await again.device.tasks.flush()
  t.alike(errors, [], 'nothing is reported')
  t.alike((await get(again.local['pending-tasks'])).data, [], 'and its row goes')
  await close(again)
})

test('a leave cut by a kill finishes at the next launch, on the room found again by its id, and lets it go', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const dir = await t.tmp()
  const bob = await cero(dir, spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const joining = open(bob.team, { invite: await invite(room, { confirm: true }) })
  await accept(
    room,
    await waitFor(async () => (await get(room.requests, { admitted: false })).data[0])
  )
  const theirs = await joining

  bob.device.tasks.suspend()
  bob.device.tasks.run(bob.device.tasks.operations.leave, theirs).catch(() => {})
  await waitFor(async () => (await get(bob.local['pending-tasks'])).data.length === 1)
  await close(bob)

  const again = await cero(dir, spec, opts)
  await waitFor(async () => !(await get(again.handles, room.id)).data)
  t.pass('gone from his list')
  await waitFor(async () => (await get(room.members, again.identity.id)).data?.state !== 'joined')
  t.pass('and Alice no longer has him')
  await again.device.tasks.flush()
  t.is(again.shared._contexts.size, 0, 'the room it opened to finish it is let go')

  await close(again)
  await close(alice)
})

test('your list: the shared contexts you are in, of a type or of all; a state named lists the others; an id reads any', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const made = await open(me.team, { name: 'Builders' })
  const key = b4a.alloc(32)
  for (const state of ['asking', 'left', 'denied']) {
    await set(me.handles, { id: state, type: 'team', key, state, invite: 'first' })
  }
  await set(me.handles, { id: 'club', type: 'club', key, state: 'in' })
  const ids = ({ data }) => data.map((row) => row.id)

  t.alike(ids(await get(me.team)), [made.id], 'of a type')
  t.alike(ids(await get(me.handles)).sort(), [made.id, 'club'].sort(), 'of all')
  t.alike(ids(await get(me.team, { state: 'left' })), ['left'], 'a state named, of a type')
  t.alike(ids(await get(me.handles, { state: 'asking' })), ['asking'], 'and of all')
  t.is((await get(me.team, 'denied')).data.state, 'denied', 'an id whatever its state')
  t.is((await get(me.messages, { limit: 1 })).data.length, 0, 'a table of yours reads as it did')

  const stream = watch(me.team)
  const seen = await new Promise((resolve) => stream.once('data', resolve))
  stream.destroy()
  t.alike(ids(seen), [made.id], 'and a watch lists the same')
  await close(me)
})

test('watch takes what get takes: for every query, its first item is what get reads', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const made = await open(me.team, { name: 'Builders' })
  await set(me.handles, { id: 'gone', type: 'team', key: b4a.alloc(32), state: 'left' })
  const { data: one } = await put(me.messages, { text: 'one' })
  await put(me.messages, { text: 'two' })
  await set(me.settings, { theme: 'dark' })
  const { data: here } = await put(me.local.tasks, { text: 'here' })
  const { data: note } = await put(made.notes, { text: 'in it' })

  const watched = (ref, query) => {
    const stream = watch(ref, query)
    return new Promise((resolve) => stream.once('data', resolve)).finally(() => stream.destroy())
  }
  const rows = [{}, { text: 'two' }, { limit: 1 }, { reverse: true }, { limit: 1, reverse: true }]
  const queries = [
    ...[undefined, one.id, 'nothing', ...rows].map((query) => [me.messages, query]),
    ...[undefined, {}].map((query) => [me.settings, query]),
    ...[undefined, here.id, { text: 'here' }].map((query) => [me.local.tasks, query]),
    ...[undefined, { state: 'left' }, 'gone', made.id].map((query) => [me.handles, query]),
    ...[undefined, { state: 'left' }, 'gone', made.id].map((query) => [me.team, query]),
    ...[undefined, note.id, { text: 'in it' }].map((query) => [made.notes, query])
  ]
  for (const [ref, query] of queries) {
    const said = ref.name + ' ' + JSON.stringify(query)
    t.alike(await watched(ref, query), await get(ref, query), said)
  }
  for (const changes of [false, true]) {
    const { data } = await watched(me.messages, { limit: 1, changes })
    t.alike(data, (await get(me.messages, { limit: 1 })).data, 'asking for changes or not')
  }
  await close(me)
})

test('watch: changes are asked for; with them, replaying every item rebuilds the rows, of a table or a single', async (t) => {
  const asked = []
  const fake = () => {
    const source = new Readable()
    const store = { refs: {}, watch: (name, query) => asked.push(query) && source }
    return { source, ref: { name: 'messages', store } }
  }
  const a = { id: 'a', text: '1' }
  const b = { id: 'b', text: '1' }

  const table = fake()
  const items = []
  const stream = watch(table.ref, { limit: 5, changes: true })
  stream.on('data', (item) => items.push(item))
  await waitFor(() => asked.length)
  t.alike(asked, [{ limit: 5 }], 'the store is asked for the rows alone')
  watch(fake().ref).destroy()
  await Promise.resolve()
  await Promise.resolve()
  t.is(asked.length, 1, 'one ended before it began asks for nothing')
  for (const data of [[a], [a, b], [{ id: 'a', text: '2' }, b], [b]]) table.source.push({ data })
  await waitFor(() => items.length === 4)
  t.alike(
    items.map((item) => item.reset),
    [true, false, false, false],
    'the first lists every row'
  )
  const rows = new Map()
  for (const { prev, next } of items.flatMap((item) => item.changes)) {
    if (next) rows.set(next.id, next)
    else rows.delete(prev.id)
  }
  t.alike([...rows.values()], [b], 'changed, added and removed')
  t.alike(
    items[1].changes,
    [{ prev: null, next: b }],
    'and a row that stayed as it was is left out'
  )
  stream.destroy()
  await waitFor(() => table.source.destroyed)
  t.pass('ending it ends the read under it')

  const single = fake()
  const told = []
  const one = watch(single.ref, { changes: true })
  one.on('data', ({ changes }) => told.push(changes))
  for (const data of [null, { name: 'a' }, { name: 'b' }]) single.source.push({ data })
  await waitFor(() => told.length === 3)
  const set = (prev, next) => [{ prev, next }]
  t.alike(told, [[], set(null, { name: 'a' }), set({ name: 'a' }, { name: 'b' })])
  const lost = new Promise((resolve) => one.once('error', resolve))
  single.source.destroy(new Error('lost'))
  t.is((await lost).message, 'lost', 'an error of the read under it is its own')

  const ended = fake()
  const after = watch(ended.ref, { changes: true })
  ended.source.destroy()
  await waitFor(() => after.destroyed)
  t.pass('and it ends when that read does')

  const plain = fake()
  const first = new Promise((resolve) => watch(plain.ref).once('data', resolve))
  plain.source.push({ data: [a] })
  t.alike(await first, { data: [a] }, 'not asked for, an item is the rows alone')
})

test('the facade: every operator is on cero, with t and schema', (t) => {
  for (const name of api) t.is(cero[name], operators[name], name)
  t.is(typeof cero.t.collection, 'function')
  t.is(typeof cero.schema, 'function')
})

test('link: an open app becomes a device of the identity behind the invite; denied, it stays as it was', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const dir = await t.tmp()
  const laptop = await cero(dir, spec, opts)
  const own = laptop.identity.id

  const turned = t.exception(link(laptop, await invite(phone)), /DENIED/)
  await deny(
    phone,
    await waitFor(async () => (await get(phone.requests, { admitted: false })).data[0]),
    'no'
  )
  await turned
  t.is(laptop.identity.id, own, 'denied: the same identity')
  t.absent(laptop.closed, 'still open')
  t.absent(fs.existsSync(path.join(dir, 'main.next')), 'and nothing of the attempt left')

  const linking = link(laptop, await invite(phone))
  const ask = (rows) => rows.find((row) => !row.admitted && row.reason !== 'no')
  await accept(phone, await waitFor(async () => ask((await get(phone.requests)).data)))
  const you = await linking
  t.is(you.identity.id, phone.identity.id, 'now you')
  t.ok(laptop.closed, 'the identity it had is closed')
  await close(you)

  const again = await cero(dir, spec, opts)
  t.is(again.identity.id, phone.identity.id, 'and a relaunch is you')
  await close(again)
  await close(phone)
})

test('restore: an open app becomes you from your phrase; your own phrase gives back what you have', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  await put(phone.messages, { text: 'from the phone' })
  const fresh = await cero(await t.tmp(), spec, opts)

  const you = await restore(fresh, await phrase(phone))
  t.is(you.identity.id, phone.identity.id, 'now you')
  t.ok(fresh.closed, 'the identity it had is closed')
  await waitFor(async () => (await get(you.messages)).data.length === 1)
  t.pass('with your data')
  t.is(await restore(you, await phrase(you)), you, 'your own phrase: the same me')

  await close(you)
  await close(phone)
})

test('peek: what a folder holds, read without starting the device', async (t) => {
  const testnet = await makeTestnet(t)
  const dir = await t.tmp()
  t.is(await peek(dir, spec), null, 'nothing yet')

  const me = await cero(dir, spec, { bootstrap: testnet.bootstrap })
  await close(me)
  t.is(await peek(dir, spec), 'ready', 'you, set up')

  const recovering = await t.tmp()
  const storage = new Storage({
    dir: path.join(recovering, 'main'),
    backend: 'bee',
    spec: spec.local
  })
  await storage.ready()
  await storage.set('keypair', { ...Identity.randomKeyPair(), setup: 'recover' })
  await storage.close()
  t.is(await peek(recovering, spec), 'recovering', 'a phrase still finding your root')
})

test('nearby: devices in range sync over Bluetooth when no network joins them', async (t) => {
  const backend = makeMockBluetooth()
  const first = await makeTestnet(t)
  const alice = await cero(await t.tmp(), spec, {
    bootstrap: first.bootstrap,
    bluetooth: { backend }
  })
  const dir = await t.tmp()
  const bob = await cero(dir, spec, { bootstrap: first.bootstrap })
  const room = await open(alice.team, { name: 'Builders' })
  const joining = open(bob.team, { invite: await invite(room, { confirm: true }) })
  await accept(
    room,
    await waitFor(async () => (await get(room.requests, { admitted: false })).data[0])
  )
  await joining
  await close(bob)

  const apart = await makeTestnet(t)
  const again = await cero(dir, spec, { bootstrap: apart.bootstrap, bluetooth: { backend } })
  const theirs = await open(again.team, { id: room.id })
  await nearby(alice, true)
  await nearby(theirs, true)
  t.is(alice.device.bluetooth.state, 'on', 'Bluetooth is on')

  await put(room.messages, { text: 'over the air' })
  await waitFor(async () => (await get(theirs.messages)).data.length === 1)
  t.pass('it reached him over Bluetooth alone')

  await nearby(alice, false)
  t.is(alice.device.bluetooth.state, 'off', 'and off again')

  await close(again)
  await close(alice)
})
