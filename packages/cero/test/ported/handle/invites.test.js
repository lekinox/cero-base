import test from 'brittle'
import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import { Identity } from '@cero-base/core/identity'
import { Invite } from '@cero-base/core/invite'
import { Pass } from '@cero-base/core/pairing'
import { Database } from '@cero-base/core/database'
import { CeroError } from '@cero-base/core/errors'

import { get, open, del } from '../../../src/operators/index.js'
import { STATUS, cero } from '../../../src/index.js'
import { Members } from '../../../src/lib/members.js'
import { spec } from '../fixtures/spec/index.js'
import {
  makeTestnet,
  makeMirror,
  waitForConnection,
  waitUntil,
  openHandle,
  ceroOpen
} from '../helpers/index.js'

test.configure({ timeout: 45000 })

async function joinAsRoot(t, testnet, inviteStr, opts = {}) {
  const peer = await openHandle(t, { testnet, ...opts })
  await peer.me.database.bootstrap({ name: 'peer-root' })
  const child = await open(peer.me.team, { invite: inviteStr })
  t.teardown(() => child.close().catch(() => {}))
  return { ...peer, room: child }
}

const memberCount = (room, n) =>
  waitUntil(async () => {
    const { data } = await get(room.members)
    return data.length === n ? true : null
  })

test('invites: a member cannot mint an invite above its own rank', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  await a.me.database.bootstrap({ name: 'a-root' })

  const room = await open(a.me.team, { name: 'clinic' })
  const b = await joinAsRoot(t, testnet, await cero.invite(room, { role: 'member' }))
  await memberCount(room, 2)

  // b joined as a member — it may pass on what it holds, and nothing above it
  await t.exception(cero.invite(b.room, { role: 'owner' }), /exceeds your own role/i)
  await t.exception(cero.invite(b.room, { role: 'admin' }), /exceeds your own role/i)
  t.ok(await cero.invite(b.room, { role: 'member' }), 'its own rank is fine')
})

test('invites: a member cannot revoke — an owner can, and every replica drops it', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  await a.me.database.bootstrap({ name: 'a-root' })
  const room = await open(a.me.team, { name: 'clinic' })
  const b = await joinAsRoot(t, testnet, await cero.invite(room, { role: 'member' }))
  await memberCount(room, 2)

  const inv = await cero.invite(room, { role: 'member' })
  const rows = async (h) => (await get(h.invites)).data.length
  t.is(await rows(room), 1, 'one live invite')

  // refused before anything reaches the log
  await t.exception(cero.revoke(b.room, inv), /remove permission/i, 'a member is refused')
  t.is(await rows(room), 1, 'the invite row is untouched')

  t.ok(await cero.revoke(room, inv), 'the owner revokes it')
  await waitUntil(async () => ((await rows(b.room)) === 0 ? true : null))
  t.is(await rows(b.room), 0, "and the member's replica drops it")
})

test('invites: survive a close/reopen — answered by a fresh handle', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  await a.me.database.bootstrap({ name: 'a-root' })

  const room = await open(a.me.team, { name: 'clinic' })
  const inviteStr = await cero.invite(room)
  const roomId = room.id
  await room.close()

  // fresh handle, fresh Pairing: the invite comes back from its row
  const reopened = await open(a.me.team, { id: roomId })
  t.teardown(() => reopened.close().catch(() => {}))

  const b = await joinAsRoot(t, testnet, inviteStr)
  t.ok(b.room, 'joiner admitted with an invite minted before the reopen')
  await memberCount(reopened, 2)

  // single-use: admission consumed the row everywhere
  await waitUntil(async () => {
    const { data } = await get(reopened.invites)
    return data.length === 0 ? true : null
  })
  t.pass('consumed single-use invite dropped from the collection')
})

test('invites: any member replica answers an invite after the minter goes offline', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  await a.me.database.bootstrap({ name: 'a-root' })
  const room = await open(a.me.team, { name: 'clinic' })
  t.teardown(() => room.close().catch(() => {}))

  const b = await joinAsRoot(t, testnet, await cero.invite(room))
  await waitForConnection(a.net)

  const invite2 = await cero.invite(room)
  // the invite must land in B's replica before A leaves
  await waitUntil(() => (b.room.pair.serving ? true : null))
  await room.close()

  const c = await joinAsRoot(t, testnet, invite2)
  t.ok(c.room, 'joiner admitted while the minting device is offline')
  await memberCount(c.room, 3)
  t.pass('member B answered an invite it never minted')
})

test('invites: revoke propagates — other members stop answering', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  await a.me.database.bootstrap({ name: 'a-root' })
  const room = await open(a.me.team, { name: 'clinic' })
  t.teardown(() => room.close().catch(() => {}))

  const b = await joinAsRoot(t, testnet, await cero.invite(room))
  await waitForConnection(a.net)

  const invite3 = await cero.invite(room)
  await waitUntil(() => (b.room.pair.serving ? true : null))

  t.ok(cero.revoke(room, invite3), 'revoke found the live invite')
  await waitUntil(async () => {
    const { data } = await get(b.room.invites)
    return data.length === 0 ? true : null
  })
  await waitUntil(() => (b.room.pair.serving ? null : true))
  t.pass('the other member no longer answers it')
})

test('invites: reuse admits multiple joiners and its row survives', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  await a.me.database.bootstrap({ name: 'a-root' })
  const room = await open(a.me.team, { name: 'clinic' })
  t.teardown(() => room.close().catch(() => {}))

  const multi = await cero.invite(room, { reuse: true })
  await joinAsRoot(t, testnet, multi)
  await joinAsRoot(t, testnet, multi)
  await memberCount(room, 3)

  const { data: rows } = await get(room.invites)
  t.is(rows.length, 1, 'reusable invite row still present after two admissions')
})

test('invites: a removed member comes back only through an invite minted after its removal', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  await a.me.database.bootstrap({ name: 'a-root' })
  const room = await open(a.me.team, { name: 'records' })
  t.teardown(() => room.close().catch(() => {}))
  const before = await cero.invite(room, { reuse: true })
  const b = await joinAsRoot(t, testnet, before)
  await memberCount(room, 2)

  // the patient revokes the clinician, who still holds the reusable invite
  await del(room.members, b.identity.id)
  await memberCount(room, 1)
  await waitUntil(async () => ((await get(b.room.members, b.identity.id)).data ? null : true))
  const err = await open(b.me.team, { invite: before }).catch((e) => e)
  t.is(err.code, 'DENIED', 'the old invite admits nobody')
  t.is(err.reason, 'removed', 'and says why')
  t.is((await get(b.me.team, room.id)).data.status, STATUS.REMOVED, 'and its row reads removed')
  t.absent((await get(room.members, b.identity.id)).data)

  const back = await open(b.me.team, { invite: await cero.invite(room) })
  t.teardown(() => back.close().catch(() => {}))
  await memberCount(room, 2)
  t.pass('an invite minted after the removal brings them back')
})

test('invites: after a removal and a rotation, an invite minted before is turned away as removed, a new one admits, and the removed member answers none', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  await a.me.database.bootstrap({ name: 'a-root' })
  const room = await open(a.me.team, { name: 'clinic' })
  t.teardown(() => room.close().catch(() => {}))

  const b = await joinAsRoot(t, testnet, await cero.invite(room))
  await waitForConnection(a.net)
  await memberCount(room, 2)
  const before = await cero.invite(room)

  await del(room.members, b.identity.id)
  await waitUntil(async () => (await get(room.status)).data.epoch === 1 || null)
  const after = await cero.invite(room)

  // the new invite's row is sealed under an epoch the removed member never learns
  t.is(b.room.database.keyring.entropy(room.database.keyring.current), null)
  await waitUntil(() => (b.room.pair.serving ? null : true))
  t.pass('the removed member stops answering joins')

  // the removal spent the invite she could have seen
  const late = await openHandle(t, { testnet })
  await late.me.database.bootstrap({ name: 'peer-root' })
  const err = await open(late.me.team, { invite: before }).catch((e) => e)
  t.is(err.code, 'DENIED', 'the invite minted before the removal admits nobody')
  t.is(err.reason, 'removed', 'and says why')

  await joinAsRoot(t, testnet, after)
  await memberCount(room, 2)
})

// two identities in `general`, the first of them alone in `plans`
async function sharing(t) {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  await a.me.database.bootstrap({ name: 'a-root' })
  const general = await open(a.me.team, { name: 'general' })
  t.teardown(() => general.close().catch(() => {}))
  const b = await joinAsRoot(t, testnet, await cero.invite(general))
  await waitUntil(async () => (await devicesOf(general, b.identity.id)).length > 0 || null)
  const plans = await open(a.me.team, { name: 'plans' })
  t.teardown(() => plans.close().catch(() => {}))
  return { testnet, a, b, general, plans }
}

const devicesOf = async (room, id) =>
  (await get(room.devices)).data.filter((d) => d.memberId === id && d.key)
const passesOf = (room) => room.database.view.find(`@${room.database.ns}/seats`, {}).toArray()
const rowOf = async (me, id) => (await get(me.handles, id)).data

test('seat: a member of a room both are in is let into another, with nothing called on her side', async (t) => {
  const { a, b, general, plans } = await sharing(t)

  const code = await cero.invite(plans, { to: b.identity.id, from: general })
  const [invite] = (await get(plans.invites)).data
  t.is(invite.to, b.identity.id, 'an invite made to her')
  t.is(b4a.toHex(Invite.parse(code).id), invite.id, 'and its code comes back')
  t.is(plans.pair.serving, false, 'which owes no answer')
  t.is((await passesOf(general)).length, 1, 'and its pass waits in the room both are in')

  await waitUntil(async () => (await rowOf(b.me, plans.id))?.status === STATUS.IN || null)
  const room = await open(b.me.team, { id: plans.id })
  t.teardown(() => room.close().catch(() => {}))
  t.is((await get(room.status)).data.role, 'member', 'she is in, at the role it named')
  await cero.put(room.notes, { text: 'hi' })
  await waitUntil(async () => (await get(plans.notes)).data.length === 1 || null)
  t.pass('and writes there')
  await memberCount(plans, 2)
  await waitUntil(async () => (await passesOf(general)).length === 0 || null)
  await waitUntil(async () => (await passesOf(b.room)).length === 0 || null)
  t.pass('her device takes the pass out once she is in')
  t.is((await get(a.me.handles, plans.id)).data?.status ?? STATUS.IN, STATUS.IN)
})

test('invites: a code made to a member lets her in by hand and nobody else', async (t) => {
  const { testnet, b, plans } = await sharing(t)
  const code = await cero.invite(plans, { to: b.identity.id })

  const stranger = await openHandle(t, { testnet })
  const err = await open(stranger.me.team, { invite: code }).catch((e) => e)
  t.is(err.code, 'DENIED', 'anyone else is turned away')

  const room = await open(b.me.team, { invite: code })
  t.teardown(() => room.close().catch(() => {}))
  t.is((await get(room.status)).data.role, 'member')
  await memberCount(plans, 2)
})

test('seat: its code joined by hand as her device finds it in the room both are in, she is in once', async (t) => {
  const { b, general, plans } = await sharing(t)
  const code = await cero.invite(plans, { to: b.identity.id, from: general })

  const room = await open(b.me.team, { invite: code })
  t.teardown(() => room.close().catch(() => {}))
  t.is((await get(room.status)).data.role, 'member')
  await memberCount(plans, 2)
  await waitUntil(async () => (await passesOf(general)).length === 0 || null)
  t.is((await devicesOf(plans, b.identity.id)).length, 1, 'on one device row')
  t.is((await get(plans.invites)).data.length, 0, 'its invite spent')
})

test('seat: a pass the room both are in cannot keep, or that room below the version that brings passes, is refused before any invite is minted', async (t) => {
  const { b, general, plans } = await sharing(t)
  const { keyring } = plans.database
  const { all } = keyring
  const entropy = Identity.randomBytes(32)
  const many = Array.from({ length: 2000 }, (_, i) => ({ epoch: i + 1, stamp: i + 2, entropy }))
  keyring.all = () => [...all.call(keyring), ...many]
  const big = await cero.invite(plans, { to: b.identity.id, from: general }).catch((e) => e)
  keyring.all = all
  t.is(big?.code, 'INVALID', 'too many keys for her devices')

  const { meta } = general.database
  const routes = { ...meta.since.routes, [`@${general.database.ns}/add-pass`]: meta.version + 1 }
  general.database.meta = { ...meta, since: { ...meta.since, routes } }
  const low = await cero.invite(plans, { to: b.identity.id, from: general }).catch((e) => e)
  general.database.meta = meta
  t.is(low?.code, 'UNSUPPORTED', 'a room with no passes yet')

  t.is((await get(plans.invites)).data.length, 0, 'no invite was minted')
  t.is((await passesOf(general)).length, 0, 'nor a pass written')
  await cero.invite(plans, { to: b.identity.id, from: general })
  t.is((await get(plans.invites)).data.length, 1, 'one is, once both hold')
})

const code = async (run) => (await run().catch((e) => e))?.code
const stateOf = async (me, id) => (await rowOf(me, id))?.status
const reaches = (me, id, state) => waitUntil(async () => (await stateOf(me, id)) === state || null)
// her row once she is out: `denied` when her join was turned away, `removed` when her device had the
// seat before it heard, which a slow link decides
const out = (me, id) =>
  waitUntil(async () => {
    const row = await rowOf(me, id)
    return [STATUS.DENIED, STATUS.REMOVED].includes(row?.status) ? row : null
  })

test('seat: a reader, a rank above your own or a room you cannot write in is DENIED, what is no seat INVALID or UNKNOWN, and nothing is written', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  await a.me.database.bootstrap({ name: 'a-root' })
  const general = await open(a.me.team, { name: 'general' })
  const plans = await open(a.me.team, { name: 'plans' })
  t.teardown(() => Promise.all([general, plans].map((room) => room.close().catch(() => {}))))
  const b = await joinAsRoot(t, testnet, await cero.invite(general))
  const c = await joinAsRoot(t, testnet, await cero.invite(general))
  const d = await joinAsRoot(t, testnet, await cero.invite(general, { role: 'reader' }))
  const reader = await open(b.me.team, { invite: await cero.invite(plans, { role: 'reader' }) })
  const member = await open(c.me.team, { invite: await cero.invite(plans) })
  const dee = await open(d.me.team, { name: 'dee' })
  t.teardown(() => Promise.all([reader, member, dee].map((room) => room.close().catch(() => {}))))
  for (const room of [general, b.room, c.room]) {
    await waitUntil(async () => (await devicesOf(room, d.identity.id)).length > 0 || null)
  }
  await memberCount(plans, 3)

  const her = d.identity.id
  t.is(
    await code(() => cero.invite(reader, { to: her, from: b.room })),
    'DENIED',
    'a reader seats nobody'
  )
  const admin = { from: c.room, role: 'admin' }
  t.is(
    await code(() => cero.invite(member, { to: her, ...admin })),
    'DENIED',
    'nor a member above her rank'
  )
  const from = { from: d.room }
  t.is(
    await code(() => cero.invite(dee, { to: b.identity.id, ...from })),
    'DENIED',
    'nor a reader in from'
  )
  t.is(
    await code(() => cero.invite(a.me, { to: her, from: general })),
    'INVALID',
    'the root seats nobody'
  )
  t.is(await code(() => cero.invite(plans, { from: general })), 'INVALID', 'nor with nobody named')
  const data = { to: her, from: general, data: b4a.from('hi') }
  t.is(await code(() => cero.invite(plans, data)), 'INVALID', 'nor with data nobody reads')
  const there = c.identity.id
  t.is(await cero.invite(plans, { to: there, from: general }), null, 'already a member')
  t.is(
    await code(() => cero.invite(plans, { to: there, from: general, role: 'reader' })),
    'INVALID',
    'a retry cannot change the role'
  )
  const other = new Identity()
  await other.ready()
  const stranger = other.id
  t.is(
    await code(() => cero.invite(plans, { to: stranger, from: general })),
    'UNKNOWN',
    'nor a stranger'
  )
  t.is(
    await code(() => cero.invite(plans, { to: her, from: 'nope' })),
    'UNKNOWN',
    'nor from no room here'
  )
  const { get: read } = general.database
  general.database.get = (name, q) =>
    name === 'devices' ? { data: [] } : read.call(general.database, name, q)
  t.is(
    await code(() => cero.invite(plans, { to: her, from: general })),
    'UNKNOWN',
    'nor with no device known'
  )
  general.database.get = read
  for (const room of [plans, reader, member, dee]) {
    t.is((await get(room.invites)).data.length, 0, 'no invite minted')
  }
  t.is((await passesOf(general)).length, 0, 'and no pass written')
})

test('seat: a pass she cannot use writes nothing on her root and nothing goes to onerror', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  await a.me.database.bootstrap({ name: 'a-root' })
  const general = await open(a.me.team, { name: 'general' })
  const plans = await open(a.me.team, { name: 'plans' })
  t.teardown(() => Promise.all([general, plans].map((room) => room.close().catch(() => {}))))
  const errors = []
  const onerror = (err) => errors.push(err)
  const b = await joinAsRoot(t, testnet, await cero.invite(general), { opts: { onerror } })
  await waitUntil(async () => (await devicesOf(general, b.identity.id)).length > 0 || null)

  const to = b.identity.id
  const add = (pass) =>
    general.database.call('add-pass', { id: b4a.toHex(Identity.randomBytes(16)), to, pass })
  const link = { key: Identity.randomBytes(32), length: 1 }
  const address = plans.database.address
  const inviteTo = (key) => Invite.create({ key, address, own: true, link }).toString()
  const { key, encryptionKey } = plans.database
  const team = b4a.from('team')
  const hers = [{ key: b.identity.device.publicKey }]
  const someone = [{ key: Identity.randomKeyPair().publicKey }]
  const nowhere = Identity.randomBytes(32)
  const unread = { key: nowhere, encryptionKey: Identity.randomBytes(32), data: team }
  await add(Identity.randomBytes(64))
  await add(Pass.seal(someone, { invite: inviteTo(key), key, encryptionKey, data: team }))
  const other = Identity.randomBytes(32)
  const foreign = { key: other, encryptionKey, data: b4a.from('nope') }
  await add(Pass.seal(hers, { invite: inviteTo(other), ...foreign }))
  await add(Pass.seal(hers, { invite: inviteTo(nowhere), ...unread }))
  await add(Pass.seal(hers, { invite: inviteTo(key), key, encryptionKey, data: team }))

  await waitUntil(() => b.room.pair._looks.size === 2 || null)
  t.pass('a pass in no form, sealed to another device or of a type her app lacks is left alone')
  t.is((await get(b.me.local.joins)).data.length, 0, 'nothing is joined before its invite shows')
  t.absent(await rowOf(b.me, plans.id), 'nothing on her root for an invite in no log')
  t.absent(await rowOf(b.me, hid.encode(nowhere)), 'nor for keys that open nothing')
  t.is((await passesOf(b.room)).length, 5, 'every pass stays')
  t.alike(errors, [], 'and onerror hears nothing')
})

// two devices that come and go, each cero() in a directory of its own
async function apart(t, opts = {}) {
  const testnet = opts.testnet || (await makeTestnet(t))
  const a = await ceroOpen(t, { ...opts, testnet })
  const general = await open(a.me.team, { name: 'general' })
  const b = await ceroOpen(t, { ...opts, testnet })
  await open(b.me.team, { invite: await cero.invite(general) })
  await waitUntil(async () => (await devicesOf(general, b.me.id)).length > 0 || null)
  const plans = await open(a.me.team, { name: 'plans' })
  return { testnet, a, b, general, plans }
}

async function back(t, { dir, testnet }, opts = {}) {
  const me = await cero(dir, spec, { bootstrap: testnet.bootstrap, ...opts })
  t.teardown(() => me.close().catch(() => {}), { order: 5 })
  return me
}

// resolves once the mirror holds what this device wrote in each room
async function mirrored(mirror, rooms) {
  for (const { database: store } of rooms) {
    const core = mirror.store.get({ key: store.writerKey })
    await core.ready()
    await waitUntil(() => core.contiguousLength >= store.bee.local.length || null)
    await core.close()
  }
}

test('seat: she is offline at the seat, and the room shows up once she opens the room both are in', async (t) => {
  const { b, general, plans } = await apart(t)
  await b.me.close()
  await cero.invite(plans, { to: b.me.id, from: general })
  const me = await back(t, b)
  t.absent(await rowOf(me, plans.id), 'nothing while the room both are in stays closed')
  await open(me.team, { id: general.id })
  await reaches(me, plans.id, STATUS.IN)
  t.pass('in once it opens')
  await waitUntil(async () => (await passesOf(general)).length === 0 || null)
  t.pass('and the pass goes')
})

test('seat: revoked before she comes, she is turned away, the pass goes and the room rotates; seated again, she is in', async (t) => {
  const { b, general, plans } = await apart(t)
  await b.me.close()
  await cero.invite(plans, { to: b.me.id, from: general })
  const [{ id }] = (await get(plans.invites)).data
  t.ok(await cero.revoke(plans, id))
  await waitUntil(async () => (await get(plans.status)).data.epoch === 1 || null)
  t.pass('her devices had its keys: the room rotates')
  const me = await back(t, b)
  await open(me.team, { id: general.id })
  t.is((await out(me, plans.id)).reason, 'revoked', 'out, with the reason')
  await waitUntil(async () => (await passesOf(general)).length === 0 || null)
  t.is((await get(plans.members)).data.length, 1, 'nobody let in')

  await cero.invite(plans, { to: b.me.id, from: general })
  await reaches(me, plans.id, STATUS.IN)
  t.pass('seated again after her row ended, she is in')
})

test('seat: revoked by a device her seat had not reached, she is out with the reason once the two meet; seated again, she is in', async (t) => {
  const testnet = await makeTestnet(t)
  const mirror = await makeMirror(t, testnet)
  const mirrors = [b4a.toHex(mirror.publicKey)]
  const { a, b, general, plans } = await apart(t, { testnet, mirrors })
  await b.me.close()
  await cero.invite(plans, { to: b.me.id, from: general })
  await mirrored(mirror, [general, plans])
  await a.me.close()
  const seated = await back(t, b, { mirrors })
  await open(seated.team, { id: general.id })
  await reaches(seated, plans.id, STATUS.IN)
  await seated.close()

  const admin = await back(t, a)
  const room = await open(admin.team, { id: plans.id })
  const [{ id }] = (await get(room.invites)).data
  t.ok(await cero.revoke(room, id), 'the invite still stands where her seat never came')
  const me = await back(t, b)
  await open(me.team, { id: plans.id })
  await reaches(me, plans.id, STATUS.REMOVED)
  const row = await rowOf(me, plans.id)
  t.is(row.reason, 'revoked', 'with the reason')
  t.is(row.removedBy, null, 'and nobody as her remover')
  t.is((await get(room.members)).data.length, 1, 'nobody let in')

  await cero.invite(room, { to: b.me.id, from: await open(admin.team, { id: general.id }) })
  await open(me.team, { id: general.id })
  await reaches(me, plans.id, STATUS.IN)
  await memberCount(room, 2)
  t.pass('seated again, she is in')
})

test('seat: past its ttl before she comes, she is let into nothing and the pass goes', async (t) => {
  const { b, general, plans } = await apart(t)
  await b.me.close()
  await cero.invite(plans, { to: b.me.id, from: general, ttl: 200 })
  await waitUntil(async () => (await get(plans.invites)).data.length === 0 || null)
  const me = await back(t, b)
  await open(me.team, { id: general.id })
  await waitUntil(async () => (await passesOf(general)).length === 0 || null)
  t.absent(await rowOf(me, plans.id), 'nothing on her root')
})

test('seat: spent by a removal of someone else before she comes, she is turned away as removed', async (t) => {
  const { testnet, b, general, plans } = await apart(t)
  const c = await ceroOpen(t, { testnet })
  await open(c.me.team, { invite: await cero.invite(plans) })
  await memberCount(plans, 2)
  await b.me.close()
  await cero.invite(plans, { to: b.me.id, from: general })
  await del(plans.members, c.me.id)
  const me = await back(t, b)
  await open(me.team, { id: general.id })
  t.is((await out(me, plans.id)).reason, 'removed')
})

test('seat: the room rotated after the seat and its other owner left as she came: she reads what was written since, with nobody to hand her the key', async (t) => {
  const { b, general, plans } = await apart(t)
  await b.me.close()
  await cero.invite(plans, { to: b.me.id, from: general, role: 'owner' })
  await cero.rotate(plans)
  await cero.put(plans.notes, { text: 'after' })
  const me = await back(t, b)
  await open(me.team, { id: general.id })
  const owners = async (room) => (await get(room.members)).data.filter((m) => m.role === 'owner')
  await waitUntil(async () => (await owners(plans)).length === 2 || null)
  // gone before her device could ask it for the key
  await cero.leave(plans)
  await reaches(me, plans.id, STATUS.IN)
  const room = await open(me.team, { id: plans.id })
  t.teardown(() => room.close().catch(() => {}))
  await waitUntil(async () => (await get(room.members)).data.length === 1 || null)
  t.pass('she reads that it left')
  t.is((await get(room.notes)).data.length, 1, 'and what was written under the new key')
})

test('seat: a rotation under way as her invite goes in does not name her, and she reads what was written since, with nobody to hand her the key', async (t) => {
  const { b, general, plans } = await apart(t)
  await b.me.close()
  // the rotation has read who it is sealed to, and waits to announce until the invite is in
  const { rotation } = plans.database
  const announce = rotation._announce.bind(rotation)
  let reached = null
  let go = null
  const parked = new Promise((resolve) => (reached = resolve))
  const held = new Promise((resolve) => (go = resolve))
  rotation._announce = async (...args) => {
    reached()
    await held
    return announce(...args)
  }
  const rotating = cero.rotate(plans)
  await parked
  const inviting = cero.invite(plans, { to: b.me.id, from: general, role: 'owner' })
  await waitUntil(async () => (await get(plans.invites)).data.length === 1 || null)
  go()
  await Promise.all([rotating, inviting])
  await cero.put(plans.notes, { text: 'after' })
  const me = await back(t, b)
  await open(me.team, { id: general.id })
  const owners = async (room) => (await get(room.members)).data.filter((m) => m.role === 'owner')
  await waitUntil(async () => (await owners(plans)).length === 2 || null)
  // gone before her device could ask it for the key
  await cero.leave(plans)
  await reaches(me, plans.id, STATUS.IN)
  const room = await open(me.team, { id: plans.id })
  t.teardown(() => room.close().catch(() => {}))
  await waitUntil(async () => (await get(room.members)).data.length === 1 || null)
  t.pass('she reads that it left')
  t.is((await get(room.notes)).data.length, 1, 'and what was written under the new key')
})

test('seat: a removal by this device as her invite goes in spends it, and no pass hands her the key that removal brought', async (t) => {
  const { testnet, b, general, plans } = await sharing(t)
  const c = await joinAsRoot(t, testnet, await cero.invite(plans))
  await memberCount(plans, 2)
  const mint = plans.pair.invite.bind(plans.pair)
  plans.pair.invite = async (opts) => {
    const code = await mint(opts)
    if (opts.keys) await cero.del(plans.members, c.identity.id)
    return code
  }
  const code = await cero.invite(plans, { to: b.identity.id, from: general })
  t.ok(code, 'the invite it made comes back')
  t.is((await get(plans.invites)).data.length, 0, 'spent by the removal')
  t.is((await passesOf(general)).length, 0, 'and nothing waits for her')
})

test('seat: the seater is offline when she comes, and she is let in through the mirror', async (t) => {
  const testnet = await makeTestnet(t)
  const mirror = await makeMirror(t, testnet)
  const mirrors = [b4a.toHex(mirror.publicKey)]
  const { a, b, general, plans } = await apart(t, { testnet, mirrors })
  await b.me.close()
  await cero.invite(plans, { to: b.me.id, from: general })
  await mirrored(mirror, [general, plans])
  await a.me.close()
  const me = await back(t, b, { mirrors })
  await open(me.team, { id: general.id })
  await reaches(me, plans.id, STATUS.IN)
  t.pass('in with nobody else online')
})

// her device stops at its `n`th claim in the room, as a killed app would, and comes back
async function stopsAt(t, n) {
  const { b, general, plans } = await apart(t)
  const { claim } = Database.prototype
  t.teardown(() => void (Database.prototype.claim = claim))
  let claims = 0
  Database.prototype.claim = async function (opts) {
    await claim.call(this, opts)
    if (this.identity.id !== b.me.id || !b4a.equals(this.key, plans.database.key)) return
    if (++claims === n) throw CeroError.CLOSED('Database')
  }
  await cero.invite(plans, { to: b.me.id, from: general })
  await waitUntil(() => claims === n || null)
  const state = await stateOf(b.me, plans.id)
  await b.me.close()
  Database.prototype.claim = claim
  const me = await back(t, b)
  await open(me.team, { id: general.id })
  await reaches(me, plans.id, STATUS.IN)
  await memberCount(plans, 2)
  t.is((await devicesOf(plans, b.me.id)).length, 1, 'one seat')
  return state
}

test('seat: stopped after its claim, before the root row moves on, she comes back in with one seat', async (t) => {
  // the offer's keys are on her root before the first claim: it reads joining at both stops
  t.is(await stopsAt(t, 1), STATUS.JOINING)
})

test('seat: stopped while her root row is joining, she comes back in with one seat', async (t) => {
  t.is(await stopsAt(t, 2), STATUS.JOINING)
})

test('seat: her other device took the seat and stopped before her root moved on, so this one sits beside it, that one comes in from her root, and so does one linked after', async (t) => {
  const { testnet, b, general, plans } = await apart(t)
  const linked = async (dir, root) => {
    const fresh = await cero(dir, spec, { bootstrap: testnet.bootstrap })
    t.teardown(() => fresh.close().catch(() => {}), { order: 5 })
    const linking = cero.switch(fresh, { invite: await cero.invite(root) })
    const asked = async () =>
      (await get(root.requests)).data.find((r) => r.status === STATUS.ASKING) || null
    await cero.accept(root, await waitUntil(asked))
    const me = await linking
    t.teardown(() => me.close().catch(() => {}), { order: 4 })
    return me
  }
  const phone = { dir: await t.tmp(), testnet }
  phone.me = await linked(phone.dir, b.me)
  await open(phone.me.team, { id: general.id })
  await waitUntil(async () => (await devicesOf(general, b.me.id)).length === 2 || null)

  // the phone is let in and stops before her root row moves on
  await b.me.close()
  const { claim } = Database.prototype
  t.teardown(() => void (Database.prototype.claim = claim))
  const device = phone.me.identity.device.publicKey
  Database.prototype.claim = async function (opts) {
    await claim.call(this, opts)
    const theirs = b4a.equals(this.identity.device.publicKey, device)
    if (theirs && b4a.equals(this.key, plans.database.key)) throw CeroError.CLOSED('Database')
  }
  await cero.invite(plans, { to: b.me.id, from: general })
  await waitUntil(async () => (await devicesOf(plans, b.me.id)).length === 1 || null)
  await phone.me.close()
  Database.prototype.claim = claim

  const me = await back(t, b)
  await open(me.team, { id: general.id })
  await reaches(me, plans.id, STATUS.IN)
  const room = await open(me.team, { id: plans.id })
  await cero.put(room.notes, { text: 'beside' })
  await waitUntil(async () => (await get(plans.notes)).data.length === 1 || null)
  t.pass('in, writing, on a writer of its own')

  const again = await back(t, phone)
  await reaches(again, plans.id, STATUS.IN)
  const theirs = await open(again.team, { id: plans.id })
  await cero.put(theirs.notes, { text: 'phone' })
  await waitUntil(async () => (await get(plans.notes)).data.length === 2 || null)
  t.pass('the phone comes in on the seat it took')
  const laptop = await linked(await t.tmp(), me)
  await reaches(laptop, plans.id, STATUS.IN)
  const late = await open(laptop.team, { id: plans.id })
  t.is(late.id, plans.id, 'one linked after opens it from her root')
})
test('seat: the room out of reach, nothing is on her root; in reach, she is in with nothing opened again', async (t) => {
  const { testnet, a, b, general, plans } = await apart(t)
  const c = await ceroOpen(t, { testnet })
  const relay = await open(c.me.team, { invite: await cero.invite(general) })
  await b.me.close()
  await cero.invite(plans, { to: b.me.id, from: general })
  await waitUntil(async () => (await passesOf(relay)).length === 1 || null)
  await a.me.close()
  const me = await back(t, b)
  const there = await open(me.team, { id: general.id })
  await waitUntil(() => there.pair._looks.size === 1 || null)
  t.absent(
    await rowOf(me, plans.id),
    'nothing on her root while only the room both are in is served'
  )
  const seater = await back(t, a)
  await open(seater.team, { id: plans.id })
  await reaches(me, plans.id, STATUS.IN)
  t.pass('in once it is in reach')
})

test('seat: the one who made it leaves before she comes: the leaving waits for her to hold it', async (t) => {
  const { a, b, general, plans } = await sharing(t)
  await b.me.close()
  await cero.invite(plans, { to: b.identity.id, from: general })
  const held = plans.database.waitHeld.bind(plans.database)
  const waiting = new Promise((resolve) => {
    plans.database.waitHeld = (opts) => {
      if (!opts?.applied) resolve()
      return held(opts)
    }
  })
  await cero.leave(plans)
  await waiting
  t.is((await rowOf(a.me, plans.id)).status, STATUS.LEAVING, 'leaving, until she comes')
})

test('seat: a delivery interrupted by closing resumes when the sender reopens', async (t) => {
  const { a, b, general, plans } = await apart(t)
  await b.me.close()
  const db = general.database
  const { call } = db
  db.call = async function (name, row) {
    if (name === 'add-pass') throw CeroError.CLOSED('delivery')
    return call.call(this, name, row)
  }
  const send = () => cero.invite(plans, { from: general, to: b.me.id })
  t.is(await code(send), 'CLOSED')
  db.call = call
  t.is(await code(send), 'INVALID', 'no claim of delivery before a pass exists')
  t.is((await get(plans.invites)).data.length, 1)
  await a.me.close()
  const sender = await back(t, a)
  const from = await open(sender.team, { id: general.id })
  const destination = await open(sender.team, { id: plans.id })
  await waitUntil(async () => (await passesOf(from)).length === 1 || null)
  t.is(await cero.invite(destination, { from, to: b.me.id }), null)
  const recipient = await back(t, b)
  await open(recipient.team, { id: from.id })
  await reaches(recipient, plans.id, STATUS.IN)
  t.pass('the original pass admits the recipient')
})

test('seat: retries preserve one invite and one pass through admission and membership', async (t) => {
  const { b, general, plans } = await apart(t)
  const opts = { to: b.me.id, from: general, ttl: 60000 }
  const again = () => cero.invite(plans, opts)
  await b.me.close()
  const [first, second] = await Promise.all([again(), again()])
  t.is(typeof first, 'string')
  t.is(second, null)
  const before = (await get(plans.invites, { to: b.me.id })).data
  t.is(before.length, 1, 'one seat open')
  t.is(await cero.invite(plans, { ...opts, ttl: 0 }), null)
  t.is(await code(() => cero.invite(plans, { ...opts, role: 'reader' })), 'INVALID')
  t.is(await code(() => cero.invite(plans, { ...opts, reuse: true })), 'INVALID')
  t.alike((await get(plans.invites)).data, before, 'no change to the invite or its expiry')
  t.is((await passesOf(general)).length, 1, 'one pass')

  const { claim } = Database.prototype
  t.teardown(() => void (Database.prototype.claim = claim))
  let held = false
  Database.prototype.claim = async function (opts) {
    if (!held && this.identity.id === b.me.id && b4a.equals(this.key, plans.database.key)) {
      held = true
      const promised = async () => (await get(plans.requests)).data.some((r) => r.promised) || null
      await waitUntil(promised)
      t.absent((await get(plans.members, b.me.id)).data, 'let in, not yet a member')
      t.is((await get(plans.invites)).data.length, 0, 'her seat used')
      t.is(await again(), null, 'her seat is not yet claimed')
    }
    return claim.call(this, opts)
  }
  const me = await back(t, b)
  await open(me.team, { id: general.id })
  await reaches(me, plans.id, STATUS.IN)
  t.ok(held)
  await memberCount(plans, 2)
  t.is(await again(), null, 'membership satisfies the retry')
  t.is((await get(plans.invites)).data.length, 0, 'none left open once she is in')
})

test('seat: a device that closes a room as soon as nothing holds it keeps the writer it came in on, and opens it seated on that one', async (t) => {
  const errors = []
  const { b, general, plans } = await apart(t, {
    maxIdleOpen: 0,
    onerror: (err) => errors.push(err)
  })
  await cero.invite(plans, { to: b.me.id, from: general })
  await reaches(b.me, plans.id, STATUS.IN)
  await waitUntil(async () => (await devicesOf(plans, b.me.id)).length === 1 || null)
  await waitUntil(async () => (await b.me.device.storage.get('joins')).data.length === 0 || null)
  const { data: kept } = await b.me.device.storage.get('handle-keypairs', plans.id)
  t.ok(kept, 'its writer is kept')
  const room = await open(b.me.team, { id: plans.id })
  t.teardown(() => room.close().catch(() => {}))
  t.ok(room.database.writable, 'and the room opens seated on it')
  t.alike(room.database.keyPair.publicKey, kept.publicKey)
  t.is((await devicesOf(plans, b.me.id)).length, 1, 'no second seat')
  t.alike(errors, [])
})

test('seat: revoked and seated again before she comes, she takes the new seat whichever pass she reads first', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await ceroOpen(t, { testnet })
  const general = await open(a.me.team, { name: 'general' })
  const b = await ceroOpen(t, { testnet })
  // a reader where the passes wait: her device cannot take one away
  await open(b.me.team, { invite: await cero.invite(general, { role: 'reader' }) })
  await waitUntil(async () => (await get(general.members)).data.length === 2 || null)
  const plans = await open(a.me.team, { name: 'plans' })
  await b.me.close()
  await cero.invite(plans, { to: b.me.id, from: general })
  const [{ id }] = (await get(plans.invites)).data
  t.ok(await cero.revoke(plans, id))
  await cero.invite(plans, { to: b.me.id, from: general })
  const errors = []
  const me = await back(t, b, { onerror: (err) => errors.push(err) })
  await open(me.team, { id: general.id })
  await reaches(me, plans.id, STATUS.IN)
  t.pass('in on the new seat')
  t.alike(errors, [], 'turned away under the old one at no point')
})

test('seat: a pass whose invite ended, read while she holds the room under another, goes and leaves her seat as it reads', async (t) => {
  const { b, general, plans } = await apart(t)
  await b.me.close()
  await cero.invite(plans, { to: b.me.id, from: general })
  const [{ id }] = (await get(plans.invites)).data
  t.ok(await cero.revoke(plans, id))
  const me = await back(t, b)
  // her root in under another invite, which the room as her device reads it does not show yet
  const ts = Date.now()
  const { key, encryptionKey } = plans.database
  const invite = await cero.invite(plans)
  await me.database.call('add-handle', {
    id: plans.id,
    type: 'team',
    key,
    encryptionKey,
    epochs: null,
    name: null,
    createdAt: ts,
    updatedAt: ts,
    state: 'in',
    invite
  })
  const { _drop } = Members.prototype
  t.teardown(() => void (Members.prototype._drop = _drop))
  const gone = new Promise((resolve) => {
    Members.prototype._drop = function (...args) {
      return _drop.apply(this, args).then(resolve)
    }
  })
  await open(me.team, { id: general.id })
  await gone
  t.pass('the pass goes')
  const row = await rowOf(me, plans.id)
  t.is(row.status, STATUS.IN, 'she stays in')
  t.is(row.invite, invite, 'under the invite she came in with')
})

test('seat: a pass whose invite never shows in its room, or whose keys open nothing of it, lets the next one for the room through', async (t) => {
  const { b, general, plans } = await apart(t)
  await b.me.close()
  const { key, encryptionKey, address } = plans.database
  const link = { key: Identity.randomBytes(32), length: 1 }
  const nowhere = Invite.create({ key, address, own: true, link }).toString()
  const hers = [{ key: b.me.identity.device.publicKey }]
  const pass = Pass.seal(hers, { invite: nowhere, key, encryptionKey, data: b4a.from('team') })
  // one whose keys open nothing of the room
  const locked = { invite: nowhere, key, encryptionKey: Identity.randomBytes(32) }
  await cero.invite(plans, { to: b.me.id, from: general })
  // both newer than hers, read first
  for (const [i, sealed] of [
    pass,
    Pass.seal(hers, { ...locked, data: b4a.from('team') })
  ].entries()) {
    await general.database.call('add-pass', {
      id: b4a.toHex(Identity.randomBytes(16)),
      to: b.me.id,
      pass: sealed,
      createdAt: Date.now() + 60000 + i
    })
  }
  const errors = []
  const me = await back(t, b, { onerror: (err) => errors.push(err) })
  await open(me.team, { id: general.id })
  await reaches(me, plans.id, STATUS.IN)
  t.pass('in on the seat that shows')
  t.alike(errors, [], 'and onerror hears nothing')
})

test('seat: a pass whose invite ended waits while a newer one for the room has not shown, and she is turned away by none', async (t) => {
  const { b, general, plans } = await apart(t)
  await b.me.close()
  await cero.invite(plans, { to: b.me.id, from: general })
  const [{ id }] = (await get(plans.invites)).data
  t.ok(await cero.revoke(plans, id))
  const { key, encryptionKey, address } = plans.database
  const link = { key: Identity.randomBytes(32), length: 1 }
  const nowhere = Invite.create({ key, address, own: true, link }).toString()
  const hers = [{ key: b.me.identity.device.publicKey }]
  await general.database.call('add-pass', {
    id: b4a.toHex(Identity.randomBytes(16)),
    to: b.me.id,
    pass: Pass.seal(hers, { invite: nowhere, key, encryptionKey, data: b4a.from('team') }),
    createdAt: Date.now() + 60000
  })
  const errors = []
  const me = await back(t, b, { onerror: (err) => errors.push(err) })
  // each read of the room that finds the ended one there
  let reads = 0
  const marked = me.shared.markRemoved.bind(me.shared)
  me.shared.markRemoved = (...args) => marked(...args).finally(() => reads++)
  await open(me.team, { id: general.id })
  await waitUntil(() => reads > 0 || null)
  const seen = reads
  await cero.invite(plans)
  await waitUntil(() => reads > seen || null)
  t.absent(await rowOf(me, plans.id), 'nothing on her root')
  t.alike(errors, [], 'and onerror hears nothing')
})

test('seat: of the passes one member leaves her, a device looks at the newest 16, and one from another member is held up by none', async (t) => {
  const { testnet, b, general, plans } = await apart(t)
  const c = await ceroOpen(t, { testnet })
  const theirs = await open(c.me.team, { invite: await cero.invite(general) })
  await waitUntil(async () => (await devicesOf(general, c.me.id)).length > 0 || null)
  await b.me.close()
  const hers = [{ key: b.me.identity.device.publicKey }]
  const link = { key: Identity.randomBytes(32), length: 1 }
  const { address } = plans.database
  for (let i = 0; i < 20; i++) {
    const key = Identity.randomBytes(32)
    const invite = Invite.create({ key, address, own: true, link }).toString()
    const fields = { invite, key, encryptionKey: Identity.randomBytes(32), data: b4a.from('team') }
    await theirs.database.call('add-pass', {
      id: b4a.toHex(Identity.randomBytes(16)),
      to: b.me.id,
      pass: Pass.seal(hers, fields),
      createdAt: Date.now() + 60000 + i
    })
  }
  await waitUntil(async () => (await passesOf(general)).length === 20 || null)
  await cero.invite(plans, { to: b.me.id, from: general })
  const me = await back(t, b)
  const there = await open(me.team, { id: general.id })
  await reaches(me, plans.id, STATUS.IN)
  t.pass('in on the seat another member gave her')
  await waitUntil(() => there.pair._looks.size === 16 || null)
  t.pass('with 16 of the 20 rooms the first one named looked at')
})

test('seat: a seat she took on her device that never counted in the room does not keep her from the next', async (t) => {
  const { b, general, plans } = await apart(t)
  await b.me.close()
  await cero.invite(plans, { to: b.me.id, from: general })
  const me = await back(t, b)
  // her root as a revoke that reached the room before her join leaves it: in, with no seat there and
  // no removal, the race no single device can be made to lose on cue
  const ts = Date.now()
  const { key, encryptionKey } = plans.database
  const invite = await cero.invite(plans)
  await me.database.call('add-handle', {
    id: plans.id,
    type: 'team',
    key,
    encryptionKey,
    epochs: null,
    name: null,
    createdAt: ts,
    updatedAt: ts,
    state: 'in',
    invite
  })
  await open(me.team, { id: general.id })
  await waitUntil(async () => (await devicesOf(plans, b.me.id)).length === 1 || null)
  t.pass('she takes the seat')
  await reaches(me, plans.id, STATUS.IN)
})

test('seat: taken out while the room is closed on her device and seated again, she takes the new seat', async (t) => {
  const errors = []
  const { b, general, plans } = await apart(t, {
    maxIdleOpen: 0,
    onerror: (err) => errors.push(err)
  })
  await cero.invite(plans, { to: b.me.id, from: general })
  await reaches(b.me, plans.id, STATUS.IN)
  await waitUntil(async () => (await devicesOf(plans, b.me.id)).length === 1 || null)
  await cero.del(plans.members, b.me.id)
  await waitUntil(async () => (await devicesOf(plans, b.me.id)).length === 0 || null)
  await cero.invite(plans, { to: b.me.id, from: general })
  await waitUntil(async () => (await devicesOf(plans, b.me.id)).length === 1 || null)
  t.pass('seated again')
  await waitUntil(async () => (await get(plans.invites)).data.length === 0 || null)
  t.pass('and no invite is left open')
  const room = await open(b.me.team, { id: plans.id })
  t.teardown(() => room.close().catch(() => {}))
  t.ok(room.database.writable, 'the room opens seated')
  t.alike(errors, [])
})

test('seat: her request turned away after she asked, her row is denied with the reason', async (t) => {
  const { b, general, plans } = await apart(t)
  const { claim } = Database.prototype
  t.teardown(() => void (Database.prototype.claim = claim))
  Database.prototype.claim = async function (opts) {
    if (this.identity.id === b.me.id && b4a.equals(this.key, plans.database.key)) {
      t.is(
        await stateOf(b.me, plans.id),
        STATUS.JOINING,
        'she asked, with the keys of the offer on her root'
      )
      const asked = async () => (await get(plans.requests)).data[0] || null
      await cero.decline(plans, await waitUntil(asked), { reason: 'not now' })
      const writer = hid.encode(this.writerKey)
      await waitUntil(() => this.view.get(`@${this.ns}/refusals`, { id: writer }))
    }
    return claim.call(this, opts)
  }
  await cero.invite(plans, { to: b.me.id, from: general })
  await reaches(b.me, plans.id, STATUS.DENIED)
  t.is((await rowOf(b.me, plans.id)).reason, 'not now')
  await waitUntil(async () => (await passesOf(general)).length === 0 || null)
  t.pass('and the pass goes')
})
