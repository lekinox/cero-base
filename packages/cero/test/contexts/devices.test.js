import test from 'brittle'
import { Database, Identity } from '@cero-base/core'
import { cero } from '../../src/index.js'
import { SharedContexts } from '../../src/contexts/shared.js'
import { readDevices } from '../../src/lib/sync.js'
import { put, get, set, del, open, close, invite } from '../../src/operators/index.js'
import { makeTestnet, spec, waitFor, second } from '../utils.js'

// you on two devices, both seated in one shared context with something written
async function seated(t, launch = {}) {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap, ...launch }
  const laptop = await cero(await t.tmp(), spec, opts)
  const room = await open(laptop.team, { name: 'Builders' })
  const phone = await second(laptop, await t.tmp(), opts)
  await waitFor(async () => (await get(phone.team)).data.length === 1)
  const mine = await open(phone.team, { id: room.id })
  await waitFor(() => mine.database.writable)
  await waitFor(async () => (await get(room.devices)).data.length === 2)
  await put(room.messages, { text: 'pre' })
  await waitFor(async () => (await get(mine.messages)).data.length === 1)
  return { laptop, phone, room, mine }
}

const toldIn = async (database, id) =>
  (await database.getMember(id))?.keys ?? { removed: [], standing: [] }
const texts = async (ctx) => (await get(ctx.messages)).data.map((row) => row.text).sort()

test('a sync during linking reads both device lists after the root opens', async (t) => {
  const opening = Promise.withResolvers()
  const key = Identity.randomBytes(32)
  const removed = []
  const database = {
    refs: {},
    getRemovedKeys: async () => removed.slice(),
    get: async () => ({ data: [{ key }] })
  }
  const me = { database, opening: opening.promise, identity: { device: { publicKey: key } } }
  me.devices = { ctx: me, name: 'devices', store: database }
  const reading = readDevices(me)
  removed.push(Identity.randomBytes(32))
  opening.resolve()
  t.alike((await reading).removed, removed)
})

test('a device of yours taken out is cut from the shared contexts open here as that resolves, and reads nothing written next', async (t) => {
  const { laptop, phone, room, mine } = await seated(t)

  await del(phone.devices, laptop.device.id)
  t.is(mine.database.keyring.seq, 1, 'it holds its new key as the removal resolves')
  await put(mine.messages, { text: 'post' })
  t.alike(await texts(mine), ['post', 'pre'], 'the device that stays reads it')
  const key = mine.database.keyring.current
  t.absent(room.database.keyring.entropy(key), 'under a key the one taken out does not hold')
  t.alike(await texts(room), ['pre'], 'which reads nothing written after')
  await close(phone)
  await close(laptop)
})

test('a device taken out while a shared context is closed here: a pass tells it, and opened again it writes under a new key', async (t) => {
  const { laptop, phone, room, mine } = await seated(t, { maxIdleOpen: 0 })
  await close(mine)
  t.ok(mine.closed, 'closed here')

  await del(phone.devices, laptop.device.id)
  await waitFor(async () => (await get(phone.local['handle-keypairs'], room.id)).data.told)
  t.pass('told by a pass, with nobody opening it')
  const again = await open(phone.team, { id: room.id })
  t.ok(again.database.keyring.seq >= 1, 'it was rotated')
  await put(again.messages, { text: 'post' })
  t.absent(
    room.database.keyring.entropy(again.database.keyring.current),
    'to a key the one taken out lacks'
  )
  t.alike(await texts(room), ['pre'], 'which reads nothing written after')
  await close(phone)
  await close(laptop)
})

test('a device of yours taken out reads nothing you write after, in what is yours', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const laptop = await second(phone, await t.tmp(), opts)
  await set(phone.profile, { name: 'seen' })
  await waitFor(async () => (await get(laptop.profile)).data?.name === 'seen')

  await del(phone.devices, laptop.device.id)
  t.is(phone.database.keyring.seq, 1, 'your key rotated with the removal')
  await set(phone.profile, { name: 'unseen' })
  await waitFor(async () => (await get(laptop.devices)).data.length === 1)
  t.absent(
    laptop.database.keyring.entropy(phone.database.keyring.current),
    'it holds no key for it'
  )
  t.is((await get(laptop.profile)).data.name, 'seen', 'and reads nothing written after')
  await close(laptop)
  await close(phone)
})

test('each one open is told once, with the device out and the one that stands, and not again at the next launch', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const dir = await t.tmp()
  const phone = await cero(dir, spec, opts)
  const rooms = [await open(phone.team, { name: 'one' }), await open(phone.team, { name: 'two' })]
  const laptop = await second(phone, await t.tmp(), opts)
  const out = laptop.identity.device.publicKey
  const before = rooms.map((room) => room.database.length)

  await del(phone.devices, laptop.device.id)
  for (const room of rooms) {
    const told = await toldIn(room.database, phone.identity.id)
    t.alike(told.removed, [out], 'the key taken out')
    t.alike(told.standing, [phone.identity.device.publicKey], 'and the one that stands')
  }
  const once = before.map((length) => length + 2)
  t.alike(
    rooms.map((room) => room.database.length),
    once,
    'one telling in each, and the rotation it carries'
  )

  const ids = rooms.map((room) => room.id)
  await Promise.all(rooms.map((room) => phone._sync._marks.get(room)))
  await close(laptop)
  await close(phone)
  const again = await cero(dir, spec, opts)
  for (const [i, id] of ids.entries()) {
    const room = await open(again.team, { id })
    await again.sync()
    t.is(room.database.length, once[i], 'and none at the next open')
    t.absent(again._sync._marks.has(room), 'marked as told, it is not looked at again')
  }
  await close(again)
})

test('a removal that arrives from another device of yours tells the ones open here', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const laptop = await second(phone, await t.tmp(), opts)
  const tablet = await second(phone, await t.tmp(), opts)
  await waitFor(async () => (await get(laptop.devices)).data.length === 3)
  const room = await open(laptop.team, { name: 'lab' })

  await del(phone.devices, tablet.device.id)
  await waitFor(async () => (await toldIn(room.database, laptop.identity.id)).standing.length === 2)
  t.pass('told by the device that has it open, with both that stand')
  await Promise.all([tablet, laptop, phone].map(close))
})

test('taken out while three are closed: each is told by the pass, none stays open, and a launch after opens none', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap, maxIdleOpen: 0 }
  const dir = await t.tmp()
  const phone = await cero(dir, spec, opts)
  const ids = []
  for (const name of ['one', 'two', 'three']) {
    const room = await open(phone.team, { name })
    ids.push(room.id)
    await close(room)
  }
  const laptop = await second(phone, await t.tmp(), opts)
  const marked = async (me) => {
    const rows = await Promise.all(ids.map((id) => get(me.local['handle-keypairs'], id)))
    return rows.every((row) => row.data?.told)
  }

  await del(phone.devices, laptop.device.id)
  await waitFor(() => marked(phone))
  await waitFor(() => phone.shared.contexts.length === 0)
  t.pass('each told, and none left open')
  await close(laptop)
  await close(phone)

  const { open: opened } = SharedContexts.prototype
  let opens = 0
  SharedContexts.prototype.open = function (...args) {
    opens++
    return opened.apply(this, args)
  }
  t.teardown(() => (SharedContexts.prototype.open = opened))
  const again = await cero(dir, spec, opts)
  await again.sync()
  await again.device.tasks.flush()
  t.is(opens, 0, 'told already, a launch opens none of them')
  await close(again)
})

test('one made after you took a device out holds that from the start, and is not told again', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), spec, opts)
  const laptop = await second(phone, await t.tmp(), opts)
  await del(phone.devices, laptop.device.id)

  const room = await open(phone.team, { name: 'after' })
  const told = await toldIn(room.database, phone.identity.id)
  t.alike(told.removed, [laptop.identity.device.publicKey], 'it holds who is out')
  // counted by the write itself: an extension may write to the room meanwhile
  const { call } = Database.prototype
  let said = 0
  Database.prototype.call = function (op, data) {
    if (op === 'revoke') said++
    return call.call(this, op, data)
  }
  t.teardown(() => (Database.prototype.call = call))
  await phone.sync()
  await phone.device.tasks.flush()
  t.is(said, 0, 'and it is not told again')
  await close(laptop)
  await close(phone)
})

test('one made after you took a device out, of a type that cannot hold that yet, is made all the same', async (t) => {
  const { team } = spec.handles
  const routes = { ...team.meta.since.routes, '@cero/revoke': team.meta.version + 1 }
  const meta = { ...team.meta, since: { ...team.meta.since, routes } }
  const older = { ...spec, handles: { ...spec.handles, team: { ...team, meta } } }
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const phone = await cero(await t.tmp(), older, opts)
  const laptop = await second(phone, await t.tmp(), opts)
  await del(phone.devices, laptop.device.id)

  const made = await open(phone.team, { name: 'after' })
  t.alike(
    await toldIn(made.database, phone.identity.id),
    { removed: [], standing: [] },
    'with nothing told'
  )
  await close(laptop)
  await close(phone)
})

test('told with nobody else there to have it, a shared context is not marked, and the next pass tells it again', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const phone = await cero(await t.tmp(), spec, opts)
  const mine = await open(phone.team, { invite: await invite(room) })
  const laptop = await second(phone, await t.tmp(), opts)
  const kept = async () => (await get(phone.local['handle-keypairs'], room.id)).data

  const { waitHeld } = Database.prototype
  Database.prototype.waitHeld = async function (opts) {
    return opts?.applied ? false : waitHeld.call(this, opts)
  }
  t.teardown(() => (Database.prototype.waitHeld = waitHeld))
  await del(phone.devices, laptop.device.id)
  await phone._sync._marks.get(mine)
  t.absent((await kept()).told, 'not marked while only it holds the telling')

  Database.prototype.waitHeld = waitHeld
  await phone.sync()
  await waitFor(async () => (await kept()).told)
  t.pass('marked once someone else has it')
  await Promise.all([laptop, phone, alice].map(close))
})

test('in one you only read, a device of yours with no seat there tells it with a proof, and the others know who is out', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const phone = await cero(await t.tmp(), spec, opts)
  const mine = await open(phone.team, { invite: await invite(room, { role: 'reader' }) })
  const laptop = await second(phone, await t.tmp(), opts)
  t.absent(mine.database.writable, 'a reader, with no seat')

  await del(phone.devices, laptop.device.id)
  const told = async () => (await toldIn(room.database, phone.identity.id)).removed
  await waitFor(async () => (await told()).length === 1)
  t.alike(await told(), [laptop.identity.device.publicKey], 'she reads who he took out')
  await Promise.all([laptop, phone, alice].map(close))
})

test('taken out while one with others in it is closed: the pass keeps it open until someone else has the telling', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const phone = await cero(await t.tmp(), spec, { ...opts, maxIdleOpen: 0 })
  const mine = await open(phone.team, { invite: await invite(room) })
  const laptop = await second(phone, await t.tmp(), opts)
  await close(mine)

  await del(phone.devices, laptop.device.id)
  await waitFor(async () => (await get(phone.local['handle-keypairs'], room.id)).data.told)
  t.pass('marked, so she had it before it was let go')
  t.is(
    (await toldIn(room.database, phone.identity.id)).removed.length,
    1,
    'and she reads who he took out'
  )
  await Promise.all([laptop, phone, alice].map(close))
})

test('a writer kept for a shared context that is on your list no more holds up no pass', async (t) => {
  const errors = []
  const launch = { maxIdleOpen: 0, onerror: (err) => errors.push(err) }
  const { laptop, phone, mine } = await seated(t, launch)
  await close(mine)
  await put(phone.local['handle-keypairs'], { ...Identity.randomKeyPair(), id: 'k'.repeat(52) })

  await del(phone.devices, laptop.device.id)
  await phone.device.tasks.flush()
  t.alike(errors, [], 'nothing is reported')
  t.alike((await get(phone.local['pending-tasks'])).data, [], 'the pass is done')
  t.ok((await get(phone.local.told)).data?.removed?.byteLength, 'and what it told is kept')
  await close(phone)
  await close(laptop)
})

test('a second device taken out while the pass for the first runs is told to every shared context, the ones already done too', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap, maxIdleOpen: 0 }
  const phone = await cero(await t.tmp(), spec, opts)
  const laptop = await second(phone, await t.tmp(), opts)
  const tablet = await second(phone, await t.tmp(), opts)
  const ids = []
  for (const name of ['one', 'two']) {
    const made = await open(phone.team, { name })
    ids.push(made.id)
    await close(made)
  }

  const sync = phone._sync
  const one = sync._one.bind(sync)
  let turn = Promise.resolve()
  let done = 0
  sync._one = (...args) => {
    const run = async () => {
      const told = await one(...args)
      if (++done === 1) await del(phone.devices, tablet.device.id)
      return told
    }
    turn = turn.then(run, run)
    return turn
  }
  await del(phone.devices, laptop.device.id)
  await phone.device.tasks.flush()

  const { removed, mark } = await readDevices(phone)
  t.is(removed.length, 2, 'both are out')
  for (const id of ids) {
    const { data: kept } = await get(phone.local['handle-keypairs'], id)
    t.alike(kept.told, mark, 'told of both')
  }
  t.alike((await get(phone.local['pending-tasks'])).data, [], 'and the pass is done')
  await Promise.all([tablet, laptop, phone].map(close))
})

test('a store whose told row holds no lists yet, as the release before left it, is told a first removal', async (t) => {
  const { laptop, phone, room, mine } = await seated(t, { maxIdleOpen: 0 })
  await close(mine)
  await set(phone.local.told, { removed: null, standing: null, stamp: null })
  const errors = []
  phone.onerror = (err) => errors.push(err)
  await del(phone.devices, laptop.device.id)
  await phone.device.tasks.flush()
  const { data: kept } = await get(phone.local['handle-keypairs'], room.id)
  t.ok(kept.told?.byteLength > 0, 'the closed one is told and marked')
  t.alike(errors, [], 'and the pass throws nothing')
  await close(phone)
  await close(laptop)
})

test('the pass tells one you let go where it is, and closes one it had to open', async (t) => {
  const { laptop, phone, room, mine } = await seated(t)
  const shut = await open(phone.team, { name: 'shut' })
  await shut.close({ all: true })
  await close(mine)
  await del(phone.devices, laptop.device.id)
  await phone.device.tasks.flush()
  const lists = await readDevices(phone)
  t.ok(await phone._sync._one(room.id, lists, null), 'the one let go is told')
  t.ok(await phone._sync._one(shut.id, lists, null), 'and the closed one')
  t.absent(mine.closing, 'the one let go is still open, idle')
  t.alike(phone.shared.contexts, [mine], 'and the closed one is closed again')
  await close(phone)
  await close(laptop)
})
