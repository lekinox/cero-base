import b4a from 'b4a'
import fs from 'fs'
import path from 'path'
import FDLock from 'fd-lock'
import { STATUS, cero, peek, derive } from '../../src/index.js'
import { Device } from '../../src/lib/device.js'
import {
  put,
  get,
  close,
  invite,
  accept,
  decline,
  suspend,
  resume,
  open,
  rotate,
  activate,
  reveal,
  send,
  receive,
  discover
} from '../../src/operators/index.js'
import { Storage, Identity, Invite, Mailbox, Pairing } from '@cero-base/core'
import { test, makeTestnet, waitFor, spec, second, onDisk } from '../utils.js'
import { makeMockBluetooth } from 'ble-swarm/mock.js'

test('startup groups keep zero, default missing fields and leave their inputs untouched', async (t) => {
  const { bootstrap } = await makeTestnet(t)
  const pairing = Object.freeze({ timeout: 0 })
  const handles = Object.freeze({ idle: 0 })
  const identity = Object.freeze({ words: 24 })
  const input = Object.freeze({ bootstrap, pairing, handles, identity })
  const me = await cero(await t.tmp(), spec, input)
  t.teardown(() => close(me))
  t.is((await reveal(me)).split(' ').length, 24)
  t.is(me.device.options.pairing.timeout, 0)
  const team = await open(me.team, { name: 'temporary' })
  await close(team)
  t.ok(team.closed, 'no idle handles retained')
  const other = await cero(await t.tmp(), spec, {
    bootstrap,
    pairing: { timeout: undefined },
    identity: {},
    handles: {}
  })
  t.teardown(() => close(other))
  t.is((await reveal(other)).split(' ').length, 12)
  t.is(other.device.options.pairing.timeout, 30000)
  t.is(other.device.options.handles.idle, 16)
  t.not(other.device.options.bluetooth, me.device.options.bluetooth, 'each store owns its defaults')
})

test('malformed startup groups fail before an identity is created', async (t) => {
  const { bootstrap } = await makeTestnet(t)
  const dir = await t.tmp()
  for (const options of [
    { pairing: 0 },
    { identity: null },
    { handles: [] },
    { identity: { words: 8 } },
    { pairing: { timeout: -1 } },
    { pairing: { timeout: '0' } },
    { pairing: { timeout: Infinity } },
    { handles: { idle: -1 } },
    { handles: { idle: 0.5 } }
  ]) {
    await t.exception(cero(dir, spec, { bootstrap, ...options }), /INVALID/)
  }
  t.is(await peek(dir, spec), null)
})

test('a first launch opens your root on the real Core: storage, identity, network, database', async (t) => {
  const testnet = await makeTestnet(t)
  const said = []
  const ontrace = (line) => said.push(line.what)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, ontrace })

  await put(me.messages, { text: 'hi' })
  t.is((await get(me.messages)).data[0].text, 'hi')

  await close(me)
  t.ok(me.database.closed, 'the database closed')
  t.ok(me.device.network.closed, 'the network closed')
  t.ok(me.device.storage.closed, 'and the storage under them, last')
  // the task: your rooms learn your devices, here with no room and nothing to say
  t.alike(said, ['open', 'task', 'written', 'close'])
})

test('a relaunch opens the same root: the same you, and your data still there', async (t) => {
  const testnet = await makeTestnet(t)
  const dir = await t.tmp()
  const opts = { bootstrap: testnet.bootstrap }

  const first = await cero(dir, spec, opts)
  await put(first.messages, { text: 'kept' })
  const { id, device } = first.identity
  const { key } = first.database
  await close(first)

  const again = await cero(dir, spec, opts)
  t.is(again.identity.id, id, 'the same you')
  t.alike(again.identity.device.publicKey, device.publicKey, 'on the same device')
  t.alike(again.database.key, key, 'the same root')
  t.is((await get(again.messages)).data[0].text, 'kept', 'your data is still there')
  await put(again.messages, { text: 'and you still write to it' })
  t.is((await get(again.messages)).data.length, 2)
  await close(again)
})

test('watched reads, a commit and an aborted transaction leave exactly the expected rows after reopen', async (t) => {
  const { bootstrap } = await makeTestnet(t)
  const dir = await t.tmp()
  const me = await cero(dir, spec, { bootstrap })
  t.teardown(() => close(me))
  for (const id of ['a', 'b', 'c']) await put(me.messages, { id, text: 'saved ' + id })
  const stream = cero.watch(me.messages, { changes: true })
  const reader = stream[Symbol.asyncIterator]()
  const first = (await reader.next()).value
  const original = JSON.stringify(first)
  const page = await get(me.messages, { reverse: true, limit: 2, total: true })
  page.data[0].text = 'only in memory'
  page.data.pop()
  await cero.tx(me, async (batch) => {
    await cero.set(batch.messages, { id: 'a', text: 'saved edit' })
    await cero.del(batch.messages, 'b')
    await put(batch.messages, { id: 'd', text: 'saved d' })
  })
  const next = (await reader.next()).value
  t.is(JSON.stringify(first), original, 'the first snapshot and changes were not rewritten')
  t.alike(next.changes.map(({ prev, next }) => [prev?.id, next?.id]).sort(), [
    [undefined, 'd'],
    ['a', 'a'],
    ['b', undefined]
  ])
  await t.exception(
    cero.tx(me, async (batch) => {
      await cero.del(batch.messages, 'c')
      await put(batch.messages, { id: 'e', text: 'never committed' })
      throw new Error('abort')
    }),
    /abort/
  )
  const expected = await get(me.messages)
  t.alike(expected.data.map(({ id, text }) => [id, text]).sort(), [
    ['a', 'saved edit'],
    ['c', 'saved c'],
    ['d', 'saved d']
  ])
  t.alike(next.data, expected.data)
  const query = Object.freeze({ gte: 'b', lt: 'e', search: 'saved', limit: 1 })
  const filtered = await get(me.messages, query)
  t.is(filtered.total, 2)
  stream.destroy()
  await close(me)
  const again = await cero(dir, spec, { bootstrap })
  t.teardown(() => close(again))
  t.alike(await get(again.messages), expected)
  t.alike(await get(again.messages, query), filtered)
})

test('your second device: invited, let in, and your data on both', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }

  const phone = await cero(await t.tmp(), spec, opts)
  await put(phone.messages, { text: 'from the phone' })

  const laptopDir = await t.tmp()
  const laptop = await second(phone, laptopDir, opts)

  t.is(laptop.identity.id, phone.identity.id, 'the same you')
  t.is((await laptop.device.storage.get('joins')).data.length, 0, 'its join is done')
  t.alike(laptop.database.key, phone.database.key, 'the same root')
  await waitFor(async () => (await get(laptop.messages)).data.length === 1)
  await put(laptop.messages, { text: 'from the laptop' })
  await waitFor(async () => (await get(phone.messages)).data.length === 2)
  t.pass('what one writes, the other has')
  t.exception(() => laptop.identity.toPhrase(), /INVALID/, 'a linked device has no phrase')

  await close(laptop)
  const again = await cero(laptopDir, spec, opts)
  t.is(again.identity.id, phone.identity.id, 'a relaunch of the laptop is still you')
  t.alike(again.database.key, phone.database.key, 'and opens the same root')
  t.is((await get(again.messages)).data.length, 2)

  await close(again)
  await close(phone)
})

test('a phrase on a new device recovers you: the same you, your root, and your data', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phoneDir = await t.tmp()
  const phone = await cero(phoneDir, spec, opts)
  await put(phone.messages, { text: 'from the phone' })

  const words = await reveal(phone)
  const laptop = await cero(await t.tmp(), spec, { ...opts, phrase: words })
  t.is(laptop.identity.id, phone.identity.id, 'the same you')
  t.alike(laptop.database.key, phone.database.key, 'your root')
  await waitFor(async () => (await get(laptop.messages)).data.length === 1)
  await put(laptop.messages, { text: 'from the laptop' })
  await waitFor(async () => (await get(phone.messages)).data.length === 2)
  t.pass('and your data, both ways')

  await close(laptop)
  await close(phone)
  const other = Identity.toPhrase(Identity.randomBytes(16))
  const again = cero(phoneDir, spec, { ...opts, phrase: other })
  await t.exception(again, /set up already/, 'another phrase on a device set up already says so')
})

test('a swap a kill cut is settled at the next launch: finished once the new storage was whole, dropped before', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const dir = await t.tmp()
  const before = await cero(dir, spec, opts)
  const was = before.identity.id
  await close(before)
  const incoming = await cero(path.join(dir, 'main.next'), spec, opts)
  const comes = incoming.identity.id
  await close(incoming)

  const dropped = await cero(dir, spec, opts)
  t.is(dropped.identity.id, was, 'cut before it was whole: the one there stays')
  t.absent(fs.existsSync(path.join(dir, 'main.next')), 'and the other is gone')
  await close(dropped)

  const again = await cero(path.join(dir, 'main.next'), spec, opts)
  await close(again)
  fs.renameSync(path.join(dir, 'main'), path.join(dir, 'main.old'))
  const finished = await cero(dir, spec, opts)
  t.is(
    finished.identity.id,
    again.identity.id,
    'cut once it was whole: the new one takes its place'
  )
  t.absent(fs.existsSync(path.join(dir, 'main.old')), 'the old one is gone')
  t.ok(comes, 'two identities, one folder')
  await close(finished)
})

// the lock beside the storages, taken as another process would: it throws while one holds it
async function hold(dir) {
  const held = new FDLock(fs.openSync(path.join(dir, 'main.lock'), 'a'))
  await held.ready()
  return held
}

// long enough for a launch that does not wait to have opened: another folder, launched after it, opens and closes
async function meanwhile(t, opts) {
  await close(await cero(await t.tmp(), spec, opts))
}

test('a folder is opened in turns: a launch frees it once its storage is open; locked, a peek and a launch wait', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const dir = await t.tmp()
  const me = await cero(dir, spec, opts)
  await (await hold(dir)).close()
  t.pass('free once the storage is open')
  t.alike(fs.readdirSync(dir).sort(), ['main', 'main.lock'], 'with nothing else left beside it')
  await close(me)

  let held = await hold(dir)
  let done = false
  const peeking = peek(dir, spec).finally(() => (done = true))
  await meanwhile(t, opts)
  t.absent(done, 'locked, a peek waits')
  await held.close()
  t.is(await peeking, 'ready', 'and reads once it is freed')

  // as a swap in another process, cut between its two renames
  const incoming = await cero(path.join(dir, 'main.next'), spec, opts)
  await close(incoming)
  held = await hold(dir)
  fs.renameSync(path.join(dir, 'main'), path.join(dir, 'main.old'))
  done = false
  const opening = cero(dir, spec, opts).finally(() => (done = true))
  await meanwhile(t, opts)
  t.absent(done, 'and so does a launch')
  t.ok(fs.existsSync(path.join(dir, 'main.old')), 'nothing moves under the lock')
  await held.close()
  const next = await opening
  t.is(next.identity.id, incoming.identity.id, 'freed, it finishes the swap that was cut')
  await close(next)
})

test('switch with a phrase holds the folder as the new identity takes its place: a launch meanwhile waits; one that fails frees it', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const words = await reveal(phone)
  const dir = await t.tmp()
  const me = await cero(dir, spec, opts)
  const rename = fs.promises.rename
  t.teardown(() => {
    fs.promises.rename = rename
  })

  fs.promises.rename = async () => {
    fs.promises.rename = rename
    throw new Error('cut')
  }
  await t.exception(cero.switch(me, { phrase: words }), /cut/)
  const back = await cero(dir, spec, opts)
  t.is(back.identity.id, me.identity.id, 'one that fails frees it: the identity there opens again')

  let second = null
  let done = false
  let go = null
  // held at its first rename: the old storage is closed, and still where a launch looks
  fs.promises.rename = async (...args) => {
    fs.promises.rename = rename
    second = cero(dir, spec, opts).finally(() => (done = true))
    second.catch(() => {})
    await new Promise((resolve) => (go = resolve))
    return rename(...args)
  }
  const restoring = cero.switch(back, { phrase: words })
  await waitFor(() => go)
  await meanwhile(t, opts)
  t.absent(done, 'a launch as it takes its place waits')
  go()
  const you = await restoring
  t.is(you.identity.id, phone.identity.id, 'restored')
  await t.exception(second, 'and finds the folder taken, as any second launch')
  await close(you)
  await close(phone)
})

test('pairing says no clearly: a device already set up, an invite not for a device, a request that is not there', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const code = await invite(phone)

  const dir = await t.tmp()
  await close(await cero(dir, spec, opts))
  await t.exception(cero(dir, spec, { ...opts, invite: code }), /INVALID: set up already/)

  const key = Identity.randomBytes(32)
  const address = Identity.randomBytes(32)
  const room = Invite.create({ key, address, link: { key, length: 1 } }).toString()
  await t.exception(cero(await t.tmp(), spec, { ...opts, invite: room }), /INVALID_INVITE/)

  await t.exception(accept(phone, { id: 'nobody' }), /UNKNOWN/)
  await close(phone)
})

test('a device turned away hears DENIED, and leaves nothing open', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)

  const dir = await t.tmp()
  const opening = cero(dir, spec, { ...opts, invite: await invite(phone) })
  const request = await waitFor(
    async () => (await get(phone.requests, { status: STATUS.ASKING })).data[0]
  )
  await decline(phone, request, { reason: 'not yours' })
  await t.exception(opening, /DENIED/)

  const fresh = await cero(dir, spec, opts)
  t.ok(fresh.opened, 'its storage opens again')
  t.not(
    fresh.identity.id,
    phone.identity.id,
    'as an identity of its own, with nothing left to go on'
  )
  await close(fresh)
  await close(phone)
})

test('a first launch killed before its root was made makes it at the next', async (t) => {
  const testnet = await makeTestnet(t)
  const dir = await t.tmp()
  const storage = new Storage({ dir: path.join(dir, 'main'), backend: 'bee', spec: spec.local })
  await storage.ready()
  const identity = new Identity()
  await identity.ready()
  await storage.set('master', { seed: identity.seed })
  await storage.set('device', Device.normalize(identity))
  await storage.set('keypair', { ...Identity.randomKeyPair(), setup: 'create' })
  await storage.close()

  const me = await cero(dir, spec, { bootstrap: testnet.bootstrap })
  t.is(me.identity.id, identity.id, 'the you it had made')
  await put(me.messages, { text: 'the root is there' })
  t.is((await get(me.messages)).data.length, 1)
  await close(me)
})

test('suspend and resume: Bluetooth, the network then the storage sleep, and wake the other way round', async (t) => {
  const testnet = await makeTestnet(t)
  const bluetooth = { backend: makeMockBluetooth() }
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, bluetooth })
  await discover(me, true)

  const said = []
  const parts = {
    bluetooth: me.device.bluetooth,
    network: me.device.network,
    storage: me.device.storage
  }
  for (const [name, part] of Object.entries(parts)) {
    for (const moment of ['suspend', 'resume']) {
      const real = part[moment].bind(part)
      part[moment] = (...args) => {
        said.push(moment + ' ' + name)
        return real(...args)
      }
    }
  }

  await suspend(me)
  await resume(me)
  t.alike(said, [
    'suspend bluetooth',
    'suspend network',
    'suspend storage',
    'resume storage',
    'resume network',
    'resume bluetooth'
  ])
  t.is(me.device.bluetooth.state, 'on', 'Bluetooth is back on')
  await put(me.messages, { text: 'after waking' })
  t.is((await get(me.messages)).data.length, 1, 'and it writes after waking')
  await close(me)
})

test('the one-call operators: phrase, address, rotate, activate', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })

  t.is((await reveal(me)).split(' ').length, 12, 'your phrase: twelve words')

  const secret = Buffer.alloc(32, 1)
  t.is(derive(secret), derive(secret), 'an address: the same for the same secret')
  t.not(derive(secret), derive(Buffer.alloc(32, 2)), 'and another for another')

  const room = await open(me.team, { name: 'Builders' })
  t.is((await rotate(room)).epoch, 1, 'a rotation gives the room a new epoch')

  const ranked = []
  room.database.setActive = (on) => ranked.push(on)
  await activate(room)
  await activate(room, false)
  t.alike(ranked, [true, false], 'activate ranks it first, and with false last')

  await close(me)
})

test("mail: Alice sends to the address of Bob's secret, and he receives it, signed by her", async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const bob = await cero(await t.tmp(), spec, opts)

  const secret = Buffer.alloc(32, 7)
  const got = new Promise((resolve) =>
    receive(bob, secret, (data, from) => resolve({ data, from }))
  )
  await alice.device.mailbox.send(Mailbox.getAddress(secret), Buffer.from('not sealed by anyone'))
  await send(alice, derive(secret), { text: 'hi Bob' })

  const { data, from } = await got
  t.alike(data, { text: 'hi Bob' })
  t.is(from.from, alice.identity.id, 'signed by Alice')
  await close(bob)
  await close(alice)
})

test('without its storage or its database it cannot start, and says which', async (t) => {
  const dir = await t.tmp()
  await t.exception(cero(undefined, spec), /REQUIRED: dir is required/)
  await t.exception(cero(dir), /REQUIRED: spec is required/)
  await t.exception(cero(dir, { tables: [] }), /INVALID: spec not built/)
})

test('a start that fails leaves nothing open: the same storage opens again', async (t) => {
  const testnet = await makeTestnet(t)
  const dir = await t.tmp()
  const opts = { bootstrap: testnet.bootstrap }
  await t.exception(cero(dir, { ...spec, dispatch: null }, opts), /INVALID/)

  const me = await cero(dir, spec, opts)
  t.ok(me.opened)
  await close(me)
})

test('the network options reach the network: channel, mirrors, relays, firewall, presence', async (t) => {
  const testnet = await makeTestnet(t)
  const key = b4a.alloc(32, 7)
  const firewall = () => false
  const me = await cero(await t.tmp(), spec, {
    bootstrap: testnet.bootstrap,
    channel: 'dev',
    mirrors: [b4a.toString(key, 'hex')],
    relays: [key],
    firewall,
    presence: { connections: 12 }
  })
  const { network } = me.device
  t.is(network.channel, 'dev')
  t.alike(network.mirrors, [key], 'mirror keys, read from hex')
  t.alike(network.relayThrough, [key], 'relay keys')
  t.is(network.firewall, firewall)
  t.is(network.presence.connections, 12, 'and the presence, over its defaults')
  await close(me)
})

test('a storage keeps the channel it was first opened on: another, or none, is CHANNEL_MISMATCH', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const dir = await t.tmp()
  await close(await cero(dir, spec, { ...opts, channel: 'dev' }))
  await t.exception(cero(dir, spec, { ...opts, channel: 'prod' }), /CHANNEL_MISMATCH/)
  await t.exception(cero(dir, spec, opts), /CHANNEL_MISMATCH/, 'none either')
  await close(await cero(dir, spec, { ...opts, channel: 'dev' }))
  t.pass('its own channel opens it')

  const plain = await t.tmp()
  await close(await cero(plain, spec, opts))
  await close(await cero(plain, spec, { ...opts, channel: 'dev' }))
  t.pass('one opened on none takes the first channel it is given')
})

test("storageKey: your seed and this device's key are unreadable on disk, and the same key opens it", async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const storageKey = b4a.alloc(32, 3)

  const plain = await t.tmp()
  const open = await cero(plain, spec, opts)
  const { seed: plainSeed } = open.identity
  await close(open)
  t.ok(await onDisk(plain, plainSeed), 'without one, the seed is on disk')

  const dir = await t.tmp()
  const me = await cero(dir, spec, { ...opts, storageKey })
  const { id, seed, device } = me.identity
  await close(me)
  t.absent(await onDisk(dir, seed), 'with one, the seed is not')
  t.absent(await onDisk(dir, device.secretKey.subarray(0, 32)), "nor this device's key")
  const again = await cero(dir, spec, { ...opts, storageKey })
  t.is(again.identity.id, id, 'the same key opens it')
  await close(again)
  t.is(await peek(dir, spec, { storageKey }), 'ready', 'and peek reads it with the key')
})

test('name and isMobile reach your device row; identity.words sets the length of a new phrase', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, {
    bootstrap: testnet.bootstrap,
    name: 'Laptop',
    isMobile: true,
    identity: { words: 24 }
  })
  const [row] = (await get(me.devices)).data
  t.is(row.name, 'Laptop')
  t.is(row.isMobile, true)
  t.is((await reveal(me)).split(' ').length, 24)
  t.is(me.id, me.identity.id, 'me.id is your identity id')
  t.alike([me.device.id, me.device.name], [row.id, 'Laptop'], 'me.device is this one, as listed')
  await close(me)
})

test('pairing.timeout: with no device of yours to reach, a phrase says TIMEOUT, and a link says it and goes on at the next launch', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const lost = Identity.toPhrase(Identity.randomBytes(16))
  const recovering = cero(await t.tmp(), spec, { ...opts, phrase: lost, pairing: { timeout: 200 } })
  await t.exception(recovering, /TIMEOUT/)

  const phone = await cero(await t.tmp(), spec, opts)
  const dir = await t.tmp()
  const code = await invite(phone)
  await t.exception(
    cero(dir, spec, { ...opts, invite: code, pairing: { timeout: 200 } }),
    /TIMEOUT/
  )
  t.is(await peek(dir, spec), 'linking', 'its request is kept')

  let shown = null
  const resumed = cero(dir, spec, { ...opts, onpairing: (id) => (shown = id) })
  const request = await waitFor(
    async () => (await get(phone.requests, { status: STATUS.ASKING })).data[0]
  )
  t.is(await waitFor(() => shown), request.id, 'it shows the id your phone lists')
  await accept(phone, request)
  const laptop = await resumed
  t.is(laptop.identity.id, phone.identity.id, 'and the next launch finishes it')
  await close(laptop)
  await close(phone)
})

test('an interrupted recovery resumes only once the seed is stored', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap, pairing: { timeout: 5000 } }
  const phone = await cero(await t.tmp(), spec, opts)
  const words = await reveal(phone)
  const set = Storage.prototype.set
  t.teardown(() => (Storage.prototype.set = set))

  for (const before of ['keypair', 'master', 'device']) {
    const dir = await t.tmp()
    Storage.prototype.set = function (name, ...args) {
      if (name === before) throw new Error('killed')
      return set.call(this, name, ...args)
    }
    await t.exception(cero(dir, spec, { ...opts, phrase: words }), /killed/)
    Storage.prototype.set = set

    const saved = before === 'device'
    t.is(await peek(dir, spec), saved ? 'recovering' : null, `stopped before writing ${before}`)
    const next = await cero(dir, spec, opts)
    if (saved) {
      t.is(next.identity.id, phone.identity.id)
      t.alike(next.database.key, phone.database.key, 'the original root')
    } else {
      t.not(next.identity.id, phone.identity.id, 'a fresh profile')
    }
    await close(next)
  }
  await close(phone)
})

test('mail: a message your function did not finish comes again at the next start', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const dir = await t.tmp()
  const bob = await cero(dir, spec, opts)
  const secret = b4a.alloc(32, 8)
  const unfinished = () => new Promise(() => {})
  const arrived = new Promise((resolve) => receive(bob, secret, () => resolve() || unfinished()))
  await send(alice, derive(secret), { text: 'hold on' })
  await arrived
  await close(bob)
  await close(alice)

  const again = await cero(dir, spec, opts)
  const data = await new Promise((resolve) => receive(again, secret, resolve))
  t.alike(data, { text: 'hold on' }, 'kept on his device, with its sender gone')
  await close(again)
})

test('mail: a send is tried again after a restart', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const secret = b4a.alloc(32, 9)
  const dir = await t.tmp()
  const alice = await cero(dir, spec, opts)
  await send(alice, derive(secret), { text: 'while you were away' })
  await close(alice)

  const bob = await cero(await t.tmp(), spec, opts)
  const got = new Promise((resolve) => receive(bob, secret, resolve))
  const again = await cero(dir, spec, opts)
  t.alike(await got, { text: 'while you were away' }, 'kept on her device across the restart')
  await close(again)
  await close(bob)
})

test('an app names a table tasks: yours, a shared one, one of this device', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => close(me))

  const team = await open(me.team, { name: 'Builders' })
  for (const ref of [me.tasks, team.tasks, me.local.tasks]) {
    await put(ref, { id: 'one', text: 'buy milk' })
    const texts = (await get(ref)).data.map((row) => row.text)
    t.alike(texts, ['buy milk'], 'holds the rows of the app, and only those')
  }
})

test('a folder set up keeps its identity: another phrase is INVALID, its own opens it', async (t) => {
  const testnet = await makeTestnet(t)
  const dir = await t.tmp()
  const opts = { bootstrap: testnet.bootstrap }
  const me = await cero(dir, spec, opts)
  const { id } = me.identity
  const words = await reveal(me)
  await close(me)

  const other = Identity.toPhrase(Identity.randomBytes(16))
  await t.exception(cero(dir, spec, { ...opts, phrase: other }), /INVALID/)
  const same = await cero(dir, spec, { ...opts, phrase: words })
  t.is(same.identity.id, id, 'its own phrase opens it')
  await close(same)
})

test('a phrase that is no phrase is refused before anything is stored', async (t) => {
  const dir = await t.tmp()
  await t.exception(cero(dir, spec, { phrase: 'eleven words are not a phrase' }), /BIP-39/)
  t.absent(fs.existsSync(path.join(dir, 'main')), 'no storage')
  t.is(await peek(dir, spec), null)
})

test('a first launch killed between its seed and its device row goes on as the one it began', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const dir = await t.tmp()
  const seed = Identity.randomBytes(16)
  const writer = Identity.randomKeyPair()
  const storage = new Storage({ dir: path.join(dir, 'main'), backend: 'bee', spec: spec.local })
  await storage.ready()
  await storage.set('keypair', { ...writer, setup: 'create' })
  await storage.set('master', { seed })
  await storage.close()

  const me = await cero(dir, spec, opts)
  const seeded = new Identity({ seed })
  await seeded.ready()
  t.is(me.identity.id, seeded.id, 'the you of the seed it kept')
  const { data: kept } = await get(me.local.keypair)
  t.alike(kept.publicKey, writer.publicKey, 'on the writer it began with')
  await close(me)
  const again = await cero(dir, spec, opts)
  t.is(again.identity.id, me.identity.id, 'and the launch after keeps it')
  await close(again)
})

test('switch with a phrase with no phrase, and link with no device invite, change nothing', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const { id } = me.identity
  const room = await open(me.team, { name: 'Builders' })

  await t.exception(cero.switch(me, { phrase: 'not a phrase at all' }), /BIP-39/)
  await t.exception(cero.switch(me, { invite: 'nothing like a code' }), /INVALID_INVITE/)
  await t.exception(cero.switch(me, { invite: await invite(room) }), /INVALID_INVITE/)
  t.absent(me.closing, 'still open')
  await put(me.messages, { text: 'still me' })
  t.is(me.identity.id, id)
  await close(me)
})

test('after a suspend: writes work once resumed, and a close needs no resume', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  await suspend(me)
  await resume(me)
  await put(me.messages, { text: 'back' })
  t.is((await get(me.messages)).data.length, 1, 'written after a resume')
  await suspend(me)
  await close(me)
  t.ok(me.closed, 'closed while suspended')
})

test('switch with a phrase: a phrase no device of yours answers for leaves you as you were, now and at the next launch', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap, pairing: { timeout: 1000 } }
  const other = await cero(await t.tmp(), spec, opts)
  const words = await reveal(other)
  await close(other)
  const dir = await t.tmp()
  const me = await cero(dir, spec, opts)
  const { id } = me.identity
  await put(me.messages, { text: 'mine' })

  await t.exception(cero.switch(me, { phrase: words }), /TIMEOUT/)
  t.absent(me.closing, 'still open')
  t.is((await get(me.messages)).data[0].text, 'mine', 'with its data')
  await close(me)
  const again = await cero(dir, spec, opts)
  t.is(again.identity.id, id, 'the next launch opens it')
  t.absent(fs.existsSync(path.join(dir, 'main.next')), 'and nothing half made is left')
  await close(again)
})

test('switch with an invite: a second link while one waits takes its place, and goes through', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const laptop = await cero(await t.tmp(), spec, opts)
  const asked = (id) =>
    waitFor(async () => {
      const { data } = await get(phone.requests, { status: STATUS.ASKING })
      return data.find((row) => !id || row.id === id)
    })

  const first = cero.switch(laptop, { invite: await invite(phone) })
  first.catch(() => {})
  await asked()
  let shown = null
  const second = cero.switch(laptop, {
    invite: await invite(phone),
    onpairing: (id) => (shown = id)
  })
  await t.exception(first, /CLOSED/, 'the first ends')
  await waitFor(() => shown)
  await accept(phone, await asked(shown))
  const you = await second
  t.is(you.identity.id, phone.identity.id, 'linked by the second')
  await close(you)
  await close(phone)
})

test('switch with an invite: your close while it waits ends it CLOSED, and the next launch opens you as you were', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const dir = await t.tmp()
  const laptop = await cero(dir, spec, opts)
  const { id } = laptop.identity

  let shown = null
  const linking = cero.switch(laptop, {
    invite: await invite(phone),
    onpairing: (asking) => (shown = asking)
  })
  linking.catch(() => {})
  await waitFor(() => shown)
  await close(laptop)
  await t.exception(linking, /CLOSED/)
  t.absent(fs.existsSync(path.join(dir, 'main.next')), 'nothing left beside it')
  const again = await cero(dir, spec, opts)
  t.is(again.identity.id, id, 'you, as you were')
  await close(again)
  await close(phone)
})

test('switch with an invite: your close with two links waiting behind the first ends all three CLOSED', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const dir = await t.tmp()
  const laptop = await cero(dir, spec, opts)
  let shown = null
  const first = cero.switch(laptop, {
    invite: await invite(phone),
    onpairing: (id) => (shown = id)
  })
  first.catch(() => {})
  await waitFor(() => shown)
  const behind = [
    cero.switch(laptop, { invite: await invite(phone) }),
    cero.switch(laptop, { invite: await invite(phone) })
  ]
  for (const waiting of behind) waiting.catch(() => {})
  await close(laptop)
  for (const waiting of [first, ...behind]) await t.exception(waiting, /CLOSED/)
  t.absent(fs.existsSync(path.join(dir, 'main.next')), 'nothing left beside it')
  await close(phone)
})

test('switch with a phrase: your close while it looks for a device of yours ends it CLOSED, and the next launch opens you', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap, pairing: { timeout: 0 } }
  const other = await cero(await t.tmp(), spec, opts)
  const words = await reveal(other)
  await close(other)
  const dir = await t.tmp()
  const me = await cero(dir, spec, opts)
  const { id } = me.identity

  const restoring = cero.switch(me, { phrase: words })
  restoring.catch(() => {})
  await waitFor(() => fs.existsSync(path.join(dir, 'main.next', 'main')))
  await close(me)
  await t.exception(restoring, /CLOSED/)
  t.absent(fs.existsSync(path.join(dir, 'main.next')), 'nothing left beside it')
  const again = await cero(dir, spec, opts)
  t.is(again.identity.id, id, 'you, as you were')
  await close(again)
})

test('a swap cut once the one there moved aside, with nothing to take its place, brings it back', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const dir = await t.tmp()
  const me = await cero(dir, spec, opts)
  const { id } = me.identity
  await put(me.messages, { text: 'mine' })
  await close(me)
  fs.renameSync(path.join(dir, 'main'), path.join(dir, 'main.old'))

  t.is(await peek(dir, spec), 'ready', 'a peek finds you')
  const again = await cero(dir, spec, opts)
  t.is(again.identity.id, id, 'and a launch opens you')
  t.is((await get(again.messages)).data[0].text, 'mine', 'with your data')
  t.absent(fs.existsSync(path.join(dir, 'main.old')), 'nothing left aside')
  await close(again)
})

for (const which of [1, 2]) {
  test(`a swap whose rename ${which} of 2 fails leaves you: the next launch opens you, with your data`, async (t) => {
    const testnet = await makeTestnet(t)
    const opts = { bootstrap: testnet.bootstrap }
    const phone = await cero(await t.tmp(), spec, opts)
    const dir = await t.tmp()
    const me = await cero(dir, spec, opts)
    const { id } = me.identity
    await put(me.messages, { text: 'mine' })
    const { rename } = fs.promises
    let renames = 0
    fs.promises.rename = async (...args) => {
      if (++renames === which) throw new Error('killed')
      return rename(...args)
    }
    t.teardown(() => (fs.promises.rename = rename))

    await t.exception(cero.switch(me, { phrase: await reveal(phone) }), /killed/)
    fs.promises.rename = rename
    const again = await cero(dir, spec, opts)
    t.is(again.identity.id, id, 'you')
    t.is((await get(again.messages)).data[0].text, 'mine', 'with your data')
    await close(again)
    await close(phone)
  })
}

test('another launch of the folder while a link waits leaves the incoming identity alone, and the link goes through', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const dir = await t.tmp()
  const laptop = await cero(dir, spec, opts)
  let shown = null
  const linking = cero.switch(laptop, {
    invite: await invite(phone),
    onpairing: (id) => (shown = id)
  })
  await waitFor(() => shown)

  await t.exception(cero(dir, spec, opts), /lock/, 'in use, the folder opens nowhere else')
  const asked = async () => (await get(phone.requests, { status: STATUS.ASKING })).data
  await accept(phone, await waitFor(async () => (await asked()).find((row) => row.id === shown)))
  const you = await linking
  t.is(you.identity.id, phone.identity.id, 'linked')
  await close(you)
  await close(phone)
})

test('a launch of a folder open elsewhere leaves what a swap staged beside it', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const dir = await t.tmp()
  const me = await cero(dir, spec, opts)
  const staged = path.join(dir, 'main.next', 'main', 'staged')
  fs.mkdirSync(path.dirname(staged), { recursive: true })
  fs.writeFileSync(staged, 'in use')

  await t.exception(cero(dir, spec, opts), /lock/)
  t.ok(fs.existsSync(staged), 'the incoming identity is still there')
  await close(me)
})

test('a linked device links another: each of them you, and all three listed', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const laptop = await second(phone, await t.tmp(), opts)
  const tablet = await second(laptop, await t.tmp(), opts)
  t.is(tablet.identity.id, phone.identity.id, 'linked by a linked device')
  await waitFor(async () => (await get(phone.devices)).data.length === 3)
  t.pass('and your first device lists all three')
  await close(tablet)
  await close(laptop)
  await close(phone)
})

test('link waits for the accept as long as the invite lasts, whatever the pairing timeout', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const laptop = await cero(await t.tmp(), spec, { ...opts, pairing: { timeout: 10000 } })
  const { join } = Pairing
  let waited = null
  Pairing.join = (mailbox, code, options) => {
    waited = options.timeout
    return join.call(Pairing, mailbox, code, options)
  }
  t.teardown(() => (Pairing.join = join))
  const linking = cero.switch(laptop, { invite: await invite(phone) })
  linking.catch(() => {})
  const asked = async () => (await get(phone.requests, { status: STATUS.ASKING })).data[0]
  await accept(phone, await waitFor(asked))
  const you = await linking
  t.is(you.identity.id, phone.identity.id, 'linked')
  t.is(
    waited,
    0,
    'the reply is waited for with no limit of its own; the seat after it keeps the pairing timeout'
  )
  await close(you)
  await close(phone)
})

test("your identity's secret key is not on disk: the device that made you relaunches, and a phrase finds its root", async (t) => {
  const testnet = await makeTestnet(t)
  const dir = await t.tmp()
  const opts = { bootstrap: testnet.bootstrap, storageKey: b4a.alloc(32, 5) }
  const me = await cero(dir, spec, opts)
  const { secretKey } = await Identity.keyPair(me.identity.seed)
  const words = await reveal(me)
  const root = me.database.key
  await close(me)
  // a secret key is its seed then its public key: the first half is the secret
  t.absent(await onDisk(dir, secretKey.subarray(0, 32)), 'not under the folder')

  const again = await cero(dir, spec, opts)
  t.ok(again.database.writable, 'the device that made you relaunches')
  const other = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, phrase: words })
  t.alike(other.database.key, root, 'and a recovery reads the pointer it wrote')
  await close(other)
  await close(again)
})

test('the phrase shows on the device that made you and on one recovered with it; a linked one has none', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const words = await reveal(phone)
  const recovered = await cero(await t.tmp(), spec, { ...opts, phrase: words })
  t.is(await reveal(recovered), words, 'a device recovered by the phrase holds it too')
  const linked = await second(phone, await t.tmp(), opts)
  await t.exception(reveal(linked), /INVALID/, 'a linked device was never given it')
  await close(linked)
  await close(recovered)
  await close(phone)
})

test('a relaunch with no network to reach opens as fast as one with', async (t) => {
  const testnet = await makeTestnet(t)
  const dir = await t.tmp()
  const first = await cero(dir, spec, { bootstrap: testnet.bootstrap })
  await put(first.messages, { text: 'x' })
  await close(first)

  const relaunch = async (bootstrap) => {
    const start = Date.now()
    const me = await cero(dir, spec, { bootstrap })
    const took = Date.now() - start
    await close(me)
    return took
  }
  // the best of three each: one slow launch under load is no wait
  const best = async (bootstrap) =>
    Math.min(await relaunch(bootstrap), await relaunch(bootstrap), await relaunch(bootstrap))
  const online = await best(testnet.bootstrap)
  const offline = await best([{ host: '127.0.0.1', port: 9 }])
  t.comment(`online ${online} ms, offline ${offline} ms`)
  t.ok(offline < online + 300, 'no wait on a network that is not there')
})

test('mail: what was sent while nobody listened arrives once someone does; a function that throws reaches onerror', async (t) => {
  const testnet = await makeTestnet(t)
  const errors = []
  const alice = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const bob = await cero(await t.tmp(), spec, {
    bootstrap: testnet.bootstrap,
    onerror: (err) => errors.push(err.message)
  })
  const secret = Buffer.alloc(32, 9)

  await send(alice, derive(secret), 'waited')
  const got = await new Promise((resolve) => {
    const stop = receive(bob, secret, (data) => resolve(data) || stop())
  })
  t.is(got, 'waited', 'it arrives once he listens')

  receive(bob, secret, () => {
    throw new Error('handler broke')
  })
  await send(alice, derive(secret), 'breaks')
  await waitFor(() => errors.length)
  t.alike(errors.slice(0, 1), ['handler broke'], 'his onerror hears it')
  await close(bob)
  await close(alice)
})

test('a fault in a core of this device, as a proof that fails, reaches onerror', async (t) => {
  const testnet = await makeTestnet(t)
  const errors = []
  const onerror = (err) => errors.push(err)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, onerror })
  const core = me.device.storage.store.get({ name: 'probe' })
  await core.ready()
  for (const session of [...core.core.monitors]) {
    session.emit('verification-error', new Error('bad proof'))
  }
  t.is(errors[0]?.message, 'bad proof')
  await core.close()
  await close(me)
})

test('mail: sent from a handle it goes as you, the same as from you, and a handle receives too', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const bob = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const his = await open(bob.team, { name: 'his' })

  const secret = Buffer.alloc(32, 8)
  const got = []
  receive(his, secret, (data, from) => got.push({ text: data.text, ...from }))
  await send(room, derive(secret), { text: 'from a handle' })
  await send(alice, derive(secret), { text: 'from her' })
  await waitFor(() => got.length === 2)
  const texts = got.map(({ text }) => text).sort()
  t.alike(texts, ['from a handle', 'from her'], 'both arrive')
  t.ok(
    got.every(({ from }) => from === alice.identity.id),
    'signed by Alice'
  )
  t.is(got[0].device, got[1].device, 'from the same device')
  await close(bob)
  await close(alice)
})

test('a spec an older Cero built cannot start, and says to rebuild it', async (t) => {
  const testnet = await makeTestnet(t)
  const dir = await t.tmp()
  const { 'pending-tasks': added, ...refs } = spec.local.meta.refs
  const local = { ...spec.local, meta: { ...spec.local.meta, refs } }
  const older = { ...spec, local }
  const meta = { ...spec.meta, rules: spec.meta.rules - 1 }
  await t.exception(peek(dir, { ...spec, meta }), /INVALID: rebuild the spec/)
  t.alike(await fs.promises.readdir(dir), [], 'an incompatible spec leaves storage untouched')
  await t.exception(cero(dir, older, { bootstrap: testnet.bootstrap }), /INVALID: rebuild the spec/)

  const me = await cero(dir, spec, { bootstrap: testnet.bootstrap })
  t.ok(me.opened, 'built again, the same storage opens')
  await close(me)
})
