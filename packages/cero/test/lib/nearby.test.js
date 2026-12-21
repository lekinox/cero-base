import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import { makeMockBluetooth } from 'ble-swarm/mock.js'
import { Duplex } from 'streamx'
import { Identity, Invite } from '@cero-base/core'
import { EventEmitter } from 'events'
import { STATUS, cero } from '../../src/index.js'
import { Nearby } from '../../src/lib/nearby.js'
import {
  get,
  set,
  open,
  close,
  invite,
  accept,
  revoke,
  discover,
  watch
} from '../../src/operators/index.js'
import { test, makeTestnet, spec, waitFor } from '../utils.js'

// alice and bob with their radios on, in range of each other
async function inRange(t, { testnet, ...bob } = {}) {
  const backend = makeMockBluetooth()
  const launch = async (more) => {
    const { bootstrap } = testnet ?? (await makeTestnet(t))
    const me = await cero(await t.tmp(), spec, { bootstrap, bluetooth: { backend }, ...more })
    await discover(me, true)
    return me
  }
  return [await launch(), await launch(bob)]
}

const seen = async (me) => (await get(me.nearby)).data

test('a device in range shows whose it is: the person, the device, the name on their profile, a phone or not', async (t) => {
  const [alice, bob] = await inRange(t, { isMobile: true })
  await set(bob.profile, { name: 'Bob' })
  const peer = await waitFor(async () => (await seen(alice)).find((row) => row.name))
  const device = hid.encode(bob.device.keyPair.publicKey)
  t.alike(
    peer,
    { id: bob.id, device, name: 'Bob', isMobile: true, handles: [] },
    'with no network between them'
  )

  t.alike(await get(alice.nearby, bob.id), { data: peer })
  t.alike(await get(alice.nearby, { isMobile: true, limit: 1 }), {
    data: [peer],
    size: 1,
    limit: 1,
    offset: 0,
    total: 1
  })
  for await (const page of watch(alice.nearby, { isMobile: false })) {
    t.alike(page, { data: [], size: 0, limit: null, offset: 0, total: 0 })
    break
  }

  const rows = []
  const stream = watch(alice.nearby)
  stream.on('data', ({ data }) => rows.push(data.map((row) => row.name).join()))
  await set(bob.profile, { name: 'Robert' })
  await waitFor(() => rows.at(-1) === 'Robert')
  t.pass('a rename reaches the devices in range, and a watch says so')
  await discover(bob, false)
  await waitFor(() => rows.at(-1) === '')
  t.pass('out of range, it is listed no more')
  stream.destroy()
  await close(bob)
  await close(alice)
})

test('a device that says it is someone else is not shown as them', async (t) => {
  const [alice, bob] = await inRange(t)
  await waitFor(async () => (await seen(alice)).length === 1)
  const victim = new Identity()
  await victim.ready()
  const told = bob.nearby.store
  told._info = { ...told._info, id: victim.id, name: 'mallory' }
  for (const send of told._senders) send()
  const link = b4a.toHex(bob.device.keyPair.publicKey)
  await waitFor(() => alice.nearby.store._heard.get(link)?.name === 'mallory')
  t.alike(await seen(alice), [], 'what another person did not sign names nobody')
  alice.nearby.store._heard.set(link, { id: 'nobody', proof: 'no proof' })
  t.alike(await seen(alice), [], 'nor does what is no proof at all')
  await close(bob)
  await close(alice)
})

test('someone with no name on their profile shows the name they have in a shared context open here', async (t) => {
  const testnet = await makeTestnet(t)
  const [alice, bob] = await inRange(t, { testnet })
  const room = await open(alice.team, { name: 'Builders' })
  const theirs = await open(bob.team, { invite: await invite(room) })
  await waitFor(async () => (await get(room.members, bob.id)).data?.status === STATUS.IN)
  t.is(
    (await waitFor(async () => (await seen(alice))[0])).name,
    null,
    'with no name anywhere, none'
  )
  await set(theirs.members, { id: bob.id, name: 'the plumber' })
  await waitFor(async () => (await seen(alice))[0]?.name === 'the plumber')
  t.pass('named as the shared context names them')
  await close(bob)
  await close(alice)
})

test('your status says the radio, and a watch of it hears the radio change', async (t) => {
  const testnet = await makeTestnet(t)
  const backend = makeMockBluetooth()
  const me = await cero(await t.tmp(), spec, {
    bootstrap: testnet.bootstrap,
    bluetooth: { backend }
  })
  const states = []
  const stream = watch(me.status)
  stream.on('data', ({ data }) => states.push(data.nearby))
  await waitFor(() => states.length === 1)
  await discover(me, true)
  await waitFor(() => states.at(-1) === STATUS.ON)
  await discover(me, false)
  await waitFor(() => states.at(-1) === STATUS.OFF)
  t.is(states[0], STATUS.OFF, 'off until it is turned on, then on, then off')
  stream.destroy()
  await close(me)
})

test('what a device told is kept while a newer link to it took the place of the old, and forgotten with its last link', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const [alice, bob] = [
    await cero(await t.tmp(), spec, opts),
    await cero(await t.tmp(), spec, opts)
  ]
  // a link between them by hand, as the radio hands one over: each end with the other's key
  const link = () => {
    const ends = []
    const end = (other, me) => {
      const stream = new Duplex({ write: (data, cb) => cb(null, ends[other].push(data)) })
      return Object.assign(stream, { remotePublicKey: me.device.keyPair.publicKey })
    }
    ends.push(end(1, bob), end(0, alice))
    alice.nearby.store._attach(ends[0])
    bob.nearby.store._attach(ends[1])
    return ends[0]
  }
  const closed = (stream) => new Promise((resolve) => stream.once('close', resolve).destroy())
  const key = b4a.toHex(bob.device.keyPair.publicKey)
  const { _heard: heard } = alice.nearby.store

  const old = link()
  await bob.nearby.store._tell()
  await waitFor(() => heard.has(key))
  const fresh = link()
  await closed(old)
  t.ok(heard.has(key), 'the old link closing forgets nothing')
  await closed(fresh)
  t.absent(heard.has(key), 'the last one does')
  await close(bob)
  await close(alice)
})

test('a link that comes up while you open is told who you are once you are open, not before', async (t) => {
  const opening = Promise.withResolvers()
  const device = Object.assign(new EventEmitter(), { links: new Set() })
  const me = {
    device,
    database: { onUpdate: (name) => t.is(name, 'profile') },
    opening: opening.promise,
    closing: false,
    onerror: t.fail
  }
  const near = new Nearby(me)
  let told = 0
  near._tell = async () => told++
  near._load = async () => {}
  near._attach = () => {}
  device.emit('link', {})
  await new Promise((resolve) => setImmediate(resolve))
  t.is(told, 0, 'not while you open')
  opening.resolve()
  await new Promise((resolve) => setImmediate(resolve))
  t.is(told, 1, 'once you are open')
})

const shown = async (me) => (await seen(me)).flatMap((peer) => peer.handles)
const asked = (room) =>
  waitFor(async () => (await get(room.requests, { status: STATUS.ASKING })).data[0])
const NEARBY = { nearby: true, confirm: true, reuse: true }

// alice and bob in range, alice in a handle of hers
async function showing(t, launch = inRange) {
  const [alice, bob] = await launch(t, { testnet: await makeTestnet(t) })
  return { alice, bob, room: await open(alice.team, { name: 'clinic' }) }
}

test('a handle invited with nearby shows on the devices in range, and one of them is in once a member accepts', async (t) => {
  const { alice, bob, room } = await showing(t)
  await invite(room, { reuse: true })
  await waitFor(async () => (await seen(bob)).length === 1)
  t.alike(await shown(bob), [], 'an invite without nearby is shown to nobody')

  const code = await invite(room, NEARBY)
  const [offer] = await waitFor(async () => (await shown(bob)).length && shown(bob))
  t.alike(offer, { id: room.id, type: 'team', name: 'clinic', invite: code })
  t.alike(await shown(alice), [], 'the other device shows none')
  const joining = open(bob.team, { invite: offer.invite })
  await accept(room, await asked(room))
  t.is((await joining).id, room.id, 'in with the invite it was shown')
  await close(bob)
  await close(alice)
})

test('a handle is shown no more once its invite is revoked or expires, and a newer invite takes the place of the one shown', async (t) => {
  const { alice, bob, room } = await showing(t)
  const first = await invite(room, NEARBY)
  await waitFor(async () => (await shown(bob)).length === 1)
  const newer = await invite(room, NEARBY)
  await waitFor(async () => (await shown(bob))[0]?.invite === newer)
  t.is((await shown(bob)).length, 1, 'one invite shown for a handle')
  await revoke(room, first)
  t.is((await shown(bob))[0].invite, newer, 'the older one revoked changes nothing')
  await revoke(room, newer)
  await waitFor(async () => (await shown(bob)).length === 0)
  t.pass('gone once revoked')

  await invite(room, { ...NEARBY, ttl: 400 })
  await waitFor(async () => (await shown(bob)).length === 1)
  await waitFor(async () => (await shown(bob)).length === 0)
  t.pass('gone at its expiry')
  await close(bob)
  await close(alice)
})

test('a handle closed on the device that shows it is shown no more, and again once it is open', async (t) => {
  const { alice, bob, room } = await showing(t)
  await invite(room, NEARBY)
  await waitFor(async () => (await shown(bob)).length === 1)
  await room.close({ all: true })
  await waitFor(async () => (await shown(bob)).length === 0)
  await open(alice.team, { id: room.id })
  await waitFor(async () => (await shown(bob)).length === 1)
  t.pass('hidden while closed, shown again with the same invite')
  await close(bob)
  await close(alice)
})

test('a handle is shown again after a restart, while its invite lives', async (t) => {
  const dir = await t.tmp()
  const backend = makeMockBluetooth()
  const { bootstrap } = await makeTestnet(t)
  const launch = async (at) => {
    const me = await cero(at, spec, { bootstrap, bluetooth: { backend } })
    await discover(me, true)
    return me
  }
  const { alice, bob, room } = await showing(t, async () => [
    await launch(dir),
    await launch(await t.tmp())
  ])
  const code = await invite(room, NEARBY)
  await waitFor(async () => (await shown(bob)).length === 1)
  await close(alice)
  await waitFor(async () => (await seen(bob)).length === 0)

  const again = await launch(dir)
  const [offer] = await waitFor(async () => (await shown(bob)).length && shown(bob))
  t.alike(offer, { id: room.id, type: 'team', name: 'clinic', invite: code })
  await close(bob)
  await close(again)
})

test('nearby on a device invite, without confirm, or as no boolean is refused', async (t) => {
  const { alice, bob, room } = await showing(t)
  await t.exception(invite(alice, { nearby: true, confirm: true }), /INVALID/, 'a device invite')
  await t.exception(invite(room, { nearby: 'yes', confirm: true }), /INVALID/, 'not a boolean')
  for (const open of [{}, { confirm: false }, { reuse: true }, { to: bob.id }]) {
    await t.exception(invite(room, { nearby: true, ...open }), /INVALID/, 'lets in unasked')
  }
  await waitFor(async () => (await seen(bob)).length === 1)
  t.alike(await shown(bob), [], 'none of them is shown')
  await close(bob)
  await close(alice)
})

test('what a device shows that is no live invite, or to a type the app lacks, is dropped; a name is cut and sixteen are kept', async (t) => {
  const { alice, bob, room } = await showing(t)
  const code = await invite(room, NEARBY)
  await waitFor(async () => (await shown(bob)).length === 1)
  const [told] = [...bob.nearby.store._heard.values()]
  // alice tells nothing more, so what bob heard is the test's to change
  alice.nearby.store._senders.clear()
  const real = { type: 'team', name: 'clinic', invite: code }
  const wrong = [{ invite: 'no-invite' }, { type: 'ward' }, { type: ['team'] }]
  told.handles = [...wrong.map((part) => ({ ...real, ...part })), { ...real, name: 7 }]
  t.alike(await shown(bob), [{ id: room.id, type: 'team', name: null, invite: code }])
  const lapsed = await invite(room, { ttl: 1 })
  await waitFor(() => Invite.parse(lapsed).expired)
  told.handles = [{ ...real, invite: lapsed }]
  t.alike(await shown(bob), [], 'an invite past its time is dropped')
  told.handles = [{ ...real, name: 'x'.repeat(500) }]
  t.is((await shown(bob))[0].name.length, 128, 'a name is cut at 128 characters')
  told.handles = Array(40).fill(real)
  t.is((await shown(bob)).length, 16, 'sixteen from one device at most')
  told.handles = 'clinic'
  t.alike(await shown(bob), [], 'no list, none')
  await close(bob)
  await close(alice)
})

test('a device tells the devices in range sixteen of the handles it shows at most', async (t) => {
  const { alice, bob, room } = await showing(t)
  await invite(room, NEARBY)
  for (let i = 0; i < 16; i++) await invite(await open(alice.team, { name: 'more-' + i }), NEARBY)
  await waitFor(() => alice.nearby.store._offers.size === 17)
  await waitFor(async () => (await shown(bob)).length === 16)
  t.pass('of the seventeen it shows')
  await close(bob)
  await close(alice)
})
