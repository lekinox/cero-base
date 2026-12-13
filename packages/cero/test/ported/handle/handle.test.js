import { verify } from '../../../src/push/index.js'
import test from 'brittle'
import process from 'process'
import b4a from 'b4a'
import c from 'compact-encoding'
import z32 from 'z32'
import { rmSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import hid from 'hypercore-id-encoding'
import { encode, createNotification } from 'blind-push'

import { Identity } from '@cero-base/core/identity'
import { Invite } from '@cero-base/core/invite'
import { Pairing } from '@cero-base/core/pairing'
import { Database } from '@cero-base/core/database'
import { Storage } from '@cero-base/core/storage'
import { encodeId, decodeId } from '@cero-base/core/blobs/codec'
import { epochEntries } from '@cero-base/core/database/encryption'
import { CeroError } from '@cero-base/core/errors'

import { SharedContext } from '../../../src/contexts/shared.js'
import { WAITS } from '../../../src/lib/constants.js'
import { resume } from '../../../src/operators/join.js'
import { sweep } from '../../../src/operators/asks.js'
import { STATUS, cero, t as T } from '../../../src/index.js'
import { build } from '../../../src/build/index.js'
import { DEFS } from '../../../src/build/internal.js'
import {
  put,
  set,
  get,
  del,
  open,
  rotate,
  accept,
  decline,
  watch,
  hook
} from '../../../src/operators/index.js'
import { Response, STATUS_ACCEPTED } from '../../../../core/src/pairing/response.js'
import { spec } from '../fixtures/spec/index.js'
import {
  makeTestnet,
  waitForConnection,
  waitUntil,
  nextRequest,
  fetch,
  openHandle,
  ceroOpen,
  addHandles,
  refusedAtClaim,
  statusIn,
  keysOf
} from '../helpers/index.js'

// ─── Phase 4: root getter, fileServer, blobs, files ops ─────────────────────

test.configure({ timeout: 45000 })

// ─── admission guards (B3.2) ──────────────────────────────────────────────

// a host's room, and people joining it, each with their own cero() as an app opens them
async function hosted(t, name) {
  const { me: host, testnet } = await ceroOpen(t)
  const room = await open(host.team, { name })
  const join = async (invite) => {
    const { me } = await ceroOpen(t, { testnet })
    const joined = await open(me.team, { invite })
    // a joiner's device seats itself: the host has the member once that claim reached it
    await waitUntil(async () => (await get(room.members, me.identity.id)).data)
    return { me, room: joined }
  }
  return { host, room, join, testnet }
}

test('invite: a confirm invite waits for the app to accept', async (t) => {
  const testnet = await makeTestnet(t)
  const host = await openHandle(t, { testnet })
  const room = await open(host.me.team, { name: 'gated' })
  const invite = await cero.invite(room, { role: 'reader', confirm: true })

  const peer = await openHandle(t, { testnet })
  const joining = open(peer.me.team, { invite })
  const request = await nextRequest(room)
  t.alike(request.identity, peer.identity.publicKey, 'the room lists who is asking')
  t.is(request.role, 'reader', 'and the role they ask for, from the invite')
  t.absent((await get(room.members, peer.identity.id)).data, 'nobody admitted yet')
  await accept(room, request)
  const joined = await joining
  t.teardown(() => joined.close().catch(() => {}))
  // its device seats itself: the host has the member once that claim reached it
  const member = await waitUntil(async () => (await get(room.members, peer.identity.id)).data)
  t.is(member.role, 'reader')
})

test('invite: made-up keys a reader sends a confirm join are not kept, the accept still lets it in', async (t) => {
  const testnet = await makeTestnet(t)
  const host = await openHandle(t, { testnet })
  const room = await open(host.me.team, { name: 'gated' })
  const reader = await openHandle(t, { testnet })
  const seen = await open(reader.me.team, { invite: await cero.invite(room, { role: 'reader' }) })
  const invite = await cero.invite(room, { confirm: true })

  const peer = await openHandle(t, { testnet })
  const joining = open(peer.me.team, { invite })
  // a reader sees where the reply goes
  const { reply } = await nextRequest(seen)
  const read = new Set()
  const put = peer.me.device.mailbox.inbox.put
  peer.me.device.mailbox.inbox.put = async (m) => {
    if (b4a.equals(m.address, reply)) read.add(m.id)
    return put(m)
  }
  const forged = {
    status: STATUS_ACCEPTED,
    reason: '',
    key: Invite.parse(invite).key,
    encryptionKey: Identity.randomBytes(32),
    epochs: []
  }
  await reader.me.device.mailbox.send(reply, c.encode(Response, forged))
  const rows = () => peer.me.device.mailbox.inbox.list()
  await waitUntil(
    async () => read.size && !(await rows()).some((m) => read.has(m.id) && !m.handled)
  )
  const { data: asking } = await get(peer.me.team, hid.encode(Invite.parse(invite).key))
  t.is(asking.status, STATUS.ASKING, 'the join still asks')
  t.absent(asking.encryptionKey, 'the made-up keys are not kept')

  await accept(room, await nextRequest(room))
  const joined = await joining
  t.teardown(() => joined.close().catch(() => {}))
  // its device seats itself: the host has the member once that claim reached it
  t.ok(await waitUntil(async () => (await get(room.members, peer.identity.id)).data))
})

test('invite: refuses a role that is not a rank', async (t) => {
  const { me } = await openHandle(t)
  const room = await open(me.team, { name: 'capped' })
  await t.exception(cero.invite(room, { role: 'volunteer' }), /not a rank/i)
})

// ─── construction ─────────────────────────────────────────────────────────

test('Handle: rejects missing store', async (t) => {
  // a launch makes its store in the folder it is given
  await t.exception(cero(undefined, spec), /dir is required/)
})

test('Handle: rejects missing spec', async (t) => {
  await t.exception(cero(await t.tmp(), undefined), /spec is required/)
})

test('Handle: a new room is written at its target, so its owner row keeps a field newer than the start', async (t) => {
  const team = spec.handles.team
  const { since } = team.meta
  const member = { ...since.types['@cero/member'], createdAt: 2 }
  const meta = {
    ...team.meta,
    version: 2,
    target: 2,
    since: { ...since, types: { ...since.types, '@cero/member': member } }
  }
  const handles = { ...spec.handles, team: { ...team, meta } }
  const { me, identity } = await openHandle(t, { spec: { ...spec, handles } })
  const room = await open(me.team, { name: 'dated' })
  t.ok((await get(room.members, identity.id)).data?.createdAt, 'the owner row has it')
})

// ─── lifecycle ────────────────────────────────────────────────────────────

test('Handle: opens and closes', async (t) => {
  const { me } = await openHandle(t)
  t.is(me.opened, true)
  t.ok(me.pair, 'the root pairs too: its own devices')
  await me.close()
  t.is(me.closed, true)
})

// ─── ref attachment ───────────────────────────────────────────────────────

test('Handle: attaches user + builtin + handle-kind refs', async (t) => {
  const { me } = await openHandle(t)
  // a ref is a plain { ctx, name, store }
  t.is(me.profile.ctx, me, 'user single')
  t.is(me.messages.ctx, me, 'user collection')
  t.is(me.members.ctx, me, 'builtin members')
  t.is(me.devices.ctx, me, 'builtin devices')
  t.is(me.team.ctx, me, 'handle-kind ref')
  t.is(me.team.store.refs[me.team.name].kind, 'handle')
})

test('Handle: ref carries handle + name + kind', async (t) => {
  const { me } = await openHandle(t)
  t.is(me.messages.ctx, me)
  t.is(me.messages.name, 'messages')
  t.is(me.messages.store.refs[me.messages.name].kind, 'collection')
})

// ─── bootstrap ────────────────────────────────────────────────────────────

test('Handle: bootstrap on fresh', async (t) => {
  const { me } = await openHandle(t, { name: 'desktop' })
  t.is(me.database.writable, true)
  t.is((await get(me.members)).data.length, 1, 'bootstrap enrolls the owner')
})

// ─── operators ────────────────────────────────────────────────────────────

test('Handle: put/get on a collection', async (t) => {
  const { me } = await openHandle(t)
  await me.database.bootstrap()
  const { data: row } = await put(me.messages, { text: 'hi' })
  t.ok(row.id)
  t.is(row.text, 'hi')
  const { data: list } = await get(me.messages)
  t.is(list.length, 1)
})

test('Handle: operators reject CLOSED after close', async (t) => {
  const { me } = await openHandle(t)
  await me.close()
  await t.exception.all(() => get(me.messages), /closed/i)
  await t.exception.all(() => put(me.messages, { text: 'x' }), /closed/i)
  let code
  try {
    await get(me.messages)
  } catch (e) {
    code = e.code
  }
  t.is(code, 'CLOSED', 'a closed-handle read throws CeroError code CLOSED')
})

test('Handle: set/get on a single', async (t) => {
  const { me } = await openHandle(t)
  await me.database.bootstrap()
  await set(me.profile, { name: 'jb' })
  const { data } = await get(me.profile)
  t.is(data.name, 'jb')
})

test('Handle: a named child names the room, not the creator device', async (t) => {
  const { me } = await openHandle(t)
  await me.database.bootstrap({ name: 'my-laptop' })
  const team = await open(me.team, { name: 'General' })
  t.teardown(() => team.close().catch(() => {}))

  t.is(team.name, 'General', 'the child handle carries the room name')

  const { data: devices } = await get(team.devices)
  t.is(devices.length, 1, 'just the creator device')
  t.absent(devices[0].name, 'creator device is NOT mislabeled with the room name')
})

test('Handle: t.extend adds a field to the member builtin', async (t) => {
  const { me } = await openHandle(t)
  await me.database.bootstrap()
  const avatar = b4a.from([7, 8, 9])
  await me.database.call('set-member', {
    id: me.id,
    key: me.database.writerKey,
    role: 'owner',
    name: 'JB',
    avatar,
    createdAt: Date.now(),
    updatedAt: Date.now()
  })
  const { data: members } = await get(me.members)
  const mine = members.find((m) => m.id === me.id)
  t.ok(mine, 'member present')
  t.alike(b4a.toBuffer(mine.avatar), b4a.toBuffer(avatar), 'extended avatar field persisted')
})

// ─── multi-device sync (same identity, claim) ─────────────────────────────

test('open: a reader opens the room by id on a second device', async (t) => {
  const testnet = await makeTestnet(t)
  const host = await openHandle(t, { testnet })
  const room = await open(host.me.team, { name: 'clinic' })
  t.teardown(() => room.close().catch(() => {}))
  await put(room.messages, { text: 'hi' })
  const a = await openHandle(t, { testnet })
  const joined = await open(a.me.team, { invite: await cero.invite(room, { role: 'reader' }) })
  t.teardown(() => joined.close().catch(() => {}))
  const b = await openHandle(t, { testnet, identity: a.identity, key: a.me.database.key })
  await b.me.database.bootstrap({ recovering: true })
  await waitUntil(async () => (await get(b.me.team)).data.length === 1)

  const reopened = await open(b.me.team, { id: joined.id })
  t.teardown(() => reopened.close().catch(() => {}))
  await waitUntil(async () => (await get(reopened.messages)).data.length === 1)
  t.absent(reopened.database.writable, 'a reader holds no seat')
  t.is(reopened.database.length, 0, 'and appends nothing')
})

test('open: an invited member opens the room by id on a second device and writes', async (t) => {
  const testnet = await makeTestnet(t)
  const host = await openHandle(t, { testnet })
  const room = await open(host.me.team, { name: 'clinic' })
  t.teardown(() => room.close().catch(() => {}))
  const a = await openHandle(t, { testnet })
  const joined = await open(a.me.team, { invite: await cero.invite(room) })
  t.teardown(() => joined.close().catch(() => {}))
  const b = await openHandle(t, { testnet, identity: a.identity, key: a.me.database.key })
  await b.me.database.bootstrap({ recovering: true })
  await waitUntil(async () => (await get(b.me.team)).data.length === 1)

  const reopened = await open(b.me.team, { id: joined.id })
  t.teardown(() => reopened.close().catch(() => {}))
  t.ok(reopened.database.writable, 'its claim seats the second device')
  await put(reopened.messages, { text: 'from the second device' })
  await waitUntil(async () => (await get(room.messages)).data.length === 1)
  t.pass('the host reads it')
})

test('open: a second device stopped once its claim landed reopens on that writer', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  const room = await open(a.me.team, { name: 'clinic' })
  t.teardown(() => room.close().catch(() => {}))
  const b = await openHandle(t, { testnet, identity: a.identity, key: a.me.database.key })
  await b.me.database.bootstrap({ recovering: true })
  await waitUntil(async () => (await get(b.me.team)).data.length === 1)

  // the device stops right after its claim reached the log
  let claimed = null
  const { _make: make } = SharedContext.prototype
  SharedContext.prototype._make = async function () {
    await make.call(this)
    const child = this
    const claim = child.database.claim.bind(child.database)
    child.database.claim = async (opts) => {
      await claim(opts)
      claimed = b4a.from(child.database.writerKey)
      throw new Error('stopped')
    }
  }
  await t.exception(open(b.me.team, { id: room.id }), /stopped/)
  SharedContext.prototype._make = make

  const reopened = await open(b.me.team, { id: room.id })
  t.teardown(() => reopened.close().catch(() => {}))
  t.alike(b4a.from(reopened.database.writerKey), claimed, 'the retry is the writer on the log')
})

// a confirm invite to a host's room, and two devices of one identity
async function twins(t) {
  const testnet = await makeTestnet(t)
  const host = await openHandle(t, { testnet })
  const room = await open(host.me.team, { name: 'clinic' })
  const invite = await cero.invite(room, { confirm: true })
  const a = await openHandle(t, { testnet })
  // on a device key of its own, as a phrase or a link gives it
  const identity = new Identity({ seed: a.identity.seed })
  await identity.ready()
  const b = await openHandle(t, { testnet, identity, key: a.me.database.key })
  await b.me.database.bootstrap({ recovering: true })
  const states = []
  const off = b.me.database.onUpdate('handles', async () => {
    const state = (await get(b.me.team, room.id)).data?.status
    if (state && states.at(-1) !== state) states.push(state)
  })
  t.teardown(off)
  return { testnet, room, invite, a, b, states }
}

test('join: a room past the budget of the network is joined at once, its invite puts it in use', async (t) => {
  const testnet = await makeTestnet(t)
  const host = await openHandle(t, { testnet })
  const rooms = []
  for (let i = 0; i < 12; i++) rooms.push(await open(host.me.team, { name: 'room ' + i }))
  const invite = await cero.invite(rooms[10])
  const peer = await openHandle(t, { testnet })
  const start = Date.now()
  await open(peer.me.team, { invite })
  const took = Date.now() - start
  t.ok(took < 10000, `joined in ${took} ms`)
})

test('a room off the network hears a device that held it before at once: the device dials it by its key', async (t) => {
  const testnet = await makeTestnet(t)
  const host = await ceroOpen(t, { testnet, presence: { active: 1, idle: 500 } })
  const quiet = await open(host.me.team, { name: 'quiet' })
  const busy = await open(host.me.team, { name: 'busy' })

  const guest = await ceroOpen(t, { testnet })
  const theirs = await open(guest.me.team, { invite: await cero.invite(quiet) })
  const id = theirs.id
  await waitUntil(() => theirs.database.known.length === 1)
  await guest.me.close()

  await put(busy.messages, { text: 'busy' })
  await waitUntil(() => quiet.database._discovery.state === 'inactive', 20000)

  const back = await cero(guest.dir, spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => back.close().catch(() => {}), { order: 5 })
  const again = await open(back.team, { id })
  await put(again.messages, { text: 'news' })
  const start = Date.now()
  const news = async () => (await get(quiet.messages)).data.some((m) => m.text === 'news')
  await waitUntil(news, 10000)
  t.pass(`arrived in ${Date.now() - start} ms`)
})

test('join: a second device reads asking, joining and in, and carries the join to in once the asking device closes after joining', async (t) => {
  const { room, invite, a, b, states } = await twins(t)
  // the second device leaves the promise to the one that asked no longer than this
  const { carry } = WAITS
  WAITS.carry = 100
  t.teardown(() => {
    WAITS.carry = carry
  })
  // the asking device stops once the keys are on its row
  a.me.shared.hold = async () => {
    throw new Error('stopped')
  }
  const joining = open(a.me.team, { invite }).catch((e) => e)
  await waitUntil(() => states.includes(STATUS.ASKING))
  await accept(room, await nextRequest(room))
  t.is((await joining).message, 'stopped')
  await waitUntil(() => states.includes(STATUS.JOINING))
  await a.me.close()
  await waitUntil(() => states.includes(STATUS.IN))
  t.alike(states, [STATUS.ASKING, STATUS.JOINING, STATUS.IN], 'the second device read every step')
  const seated = await open(b.me.team, { id: room.id })
  t.teardown(() => seated.close().catch(() => {}))
  t.ok(seated.database.writable, 'and took its seat')
})

test('join: a cancel from a second device ends the join on the first with CANCELLED, and its request goes from the room', async (t) => {
  const { room, invite, a, b, states } = await twins(t)
  const joining = open(a.me.team, { invite }).catch((e) => e)
  await waitUntil(() => states.includes(STATUS.ASKING))
  await nextRequest(room)
  t.ok(await cero.cancel(b.me, invite), 'no join of its own, the second device cancels it')
  t.is((await joining).code, 'CANCELLED')
  await waitUntil(() => a.me.device.tasks._running.size === 0)
  t.pass('the first device stopped carrying it')
  await waitUntil(async () => (await get(room.requests)).data.length === 0)
  t.pass('the room no longer lists it')
})

test('join: a cancel from a second device while the asking one is offline takes the request back once it is online, and its launch then deletes the row', async (t) => {
  const { room, invite, a, b, states } = await twins(t)
  const joining = open(a.me.team, { invite }).catch((e) => e)
  const request = await nextRequest(room)
  // the second device read the ask before the first goes offline
  await waitUntil(() => states.includes(STATUS.ASKING))
  await cero.suspend(a.me)
  t.ok(await cero.cancel(b.me, invite))
  await sweep(b.me)
  const row = async (me) => (await get(me.team, room.id)).data
  t.is(
    (await row(b.me))?.status,
    STATUS.CANCELLED,
    'a launch keeps a cancel the asking device owes'
  )
  await cero.resume(a.me)
  t.is((await joining).code, 'CANCELLED')
  await waitUntil(async () => (await get(room.requests)).data.length === 0)
  t.is((await accept(room, request).catch((e) => e))?.code, 'UNKNOWN', 'nothing left to approve')
  await sweep(a.me)
  await waitUntil(async () => !(await row(b.me)))
  t.absent((await a.me.device.storage.get('handle-keypairs', room.id)).data, 'and its writer goes')
})

test('join: a cancel from a second device that then asks under another invite, while the asking one is offline, takes the first request back once it is online', async (t) => {
  const { room, invite, a, b, states } = await twins(t)
  const second = await cero.invite(room, { confirm: true })
  const joining = open(a.me.team, { invite }).catch((e) => e)
  const request = await nextRequest(room)
  // the second device read the ask before the first goes offline
  await waitUntil(() => states.includes(STATUS.ASKING))
  await cero.suspend(a.me)
  t.ok(await cero.cancel(b.me, invite))
  open(b.me.team, { invite: second }).catch(() => {})
  await nextRequest(room, request)
  await cero.resume(a.me)
  await waitUntil(async () => (await get(a.me.team, room.id)).data?.invite === second)
  const ended = await Promise.race([joining, new Promise((r) => setTimeout(r, 10000, null))])
  t.is(ended?.code, 'CANCELLED', 'the join under the first invite ends')
  const left = async () => !(await get(room.requests)).data.some((r) => r.id === request.id)
  t.ok(await waitUntil(left, 5000).catch(() => false), 'its request leaves the room')
  const row = (await get(a.me.team, room.id)).data
  t.alike(
    [row?.status, row?.invite],
    [STATUS.ASKING, second],
    'and the join under the other one goes on'
  )
})

test('join: a cancelled row the app deletes on a second device, while the asking one is offline, still takes the request back once it is online', async (t) => {
  const { room, invite, a, b, states } = await twins(t)
  const joining = open(a.me.team, { invite }).catch((e) => e)
  const request = await nextRequest(room)
  // the second device read the ask before the first goes offline
  await waitUntil(() => states.includes(STATUS.ASKING))
  await cero.suspend(a.me)
  t.ok(await cero.cancel(b.me, invite))
  await del(b.me.team, room.id)
  await cero.resume(a.me)
  await waitUntil(async () => !(await get(a.me.team, room.id)).data)
  const ended = await Promise.race([joining, new Promise((r) => setTimeout(r, 10000, null))])
  t.is(ended?.code, 'CANCELLED', 'the join ends')
  const left = async () => !(await get(room.requests)).data.some((r) => r.id === request.id)
  t.ok(await waitUntil(left, 5000).catch(() => false), 'its request leaves the room')
})

test('join: a cancelled row a second device deletes and asks again under the same invite, while the asking one is offline, takes the first request back once it is online', async (t) => {
  const { room, invite, a, b, states } = await twins(t)
  const joining = open(a.me.team, { invite }).catch((e) => e)
  const request = await nextRequest(room)
  // the second device read the ask before the first goes offline
  await waitUntil(() => states.includes(STATUS.ASKING))
  await cero.suspend(a.me)
  t.ok(await cero.cancel(b.me, invite))
  await del(b.me.team, room.id)
  open(b.me.team, { invite }).catch(() => {})
  const latest = await nextRequest(room, request)
  await cero.resume(a.me)
  const ended = await Promise.race([joining, new Promise((r) => setTimeout(r, 10000, null))])
  t.is(ended?.code, 'CANCELLED', 'the join under the first request ends')
  const left = async () => !(await get(room.requests)).data.some((r) => r.id === request.id)
  t.ok(await waitUntil(left, 5000).catch(() => false), 'its request leaves the room')
  t.is((await get(a.me.team, room.id)).data?.status, STATUS.ASKING, 'the latest ask stands')
  t.ok(
    (await get(room.requests)).data.some((r) => r.id === latest.id),
    'and its request waits'
  )
})

test('join: a cancel under the invite a device asked with, once a second device asked again under another, ends the ask that stands', async (t) => {
  const { room, invite, a, b } = await twins(t)
  const second = await cero.invite(room, { confirm: true })
  const first = open(a.me.team, { invite }).catch((e) => e)
  const request = await nextRequest(room)
  open(b.me.team, { invite: second }).catch(() => {})
  const latest = await nextRequest(room, request)
  t.is((await first).code, 'CANCELLED', 'the first ask is taken back')
  t.ok(await cero.cancel(a.me, invite), 'a join was asking')
  const row = async () => (await get(b.me.team, room.id)).data
  const ended = await waitUntil(async () => (await row())?.status === STATUS.CANCELLED, 5000).catch(
    () => false
  )
  t.ok(ended, 'the row reads cancelled on every device')
  const left = async () => !(await get(room.requests)).data.some((r) => r.id === latest.id)
  t.ok(await waitUntil(left, 5000).catch(() => false), 'and the request that stood leaves the room')
})

test('join: a cancel the join beats once it read the row asking cancels nothing, and the join lands', async (t) => {
  const testnet = await makeTestnet(t)
  const host = await openHandle(t, { testnet })
  const room = await open(host.me.team, { name: 'clinic' })
  const invite = await cero.invite(room, { confirm: true })
  const { me } = await ceroOpen(t, { testnet })
  const joining = open(me.team, { invite }).catch((e) => e)
  const request = await nextRequest(room)
  const read = me.database.get
  let asking = null
  // she is in right after the cancel read the row
  me.database.get = async function (name, query) {
    const result = await read.call(this, name, query)
    if (name !== 'handles' || query !== room.id || asking) return result
    asking = result
    await accept(room, request)
    await waitUntil(async () => (await read.call(this, name, query)).data?.state === 'in')
    return asking
  }
  t.is(await cero.cancel(me, invite), false, 'nothing was cancelled')
  me.database.get = read
  const joined = await joining
  t.is(joined.id, room.id, 'the join lands')
  await joined.close()
})

test('join: a cancel ends a join let in whose room is no longer reached', async (t) => {
  const { me: host, testnet } = await ceroOpen(t)
  const room = await open(host.team, { name: 'clinic' })
  const invite = await cero.invite(room)
  const { me } = await ceroOpen(t, { testnet })
  // the room goes as the join enters it: nobody is left to seat this device
  const entering = new Promise((resolve) => {
    const enter = me.shared.hold.bind(me.shared)
    me.shared.hold = async (...args) => {
      await host.close()
      resolve()
      return enter(...args)
    }
  })
  const joining = open(me.team, { invite }).catch((e) => e)
  await entering
  t.is((await get(me.team, room.id)).data.status, STATUS.JOINING, 'let in, not seated')
  t.is(await cero.cancel(me, invite), true, 'cancelled')
  t.is((await joining).code, 'CANCELLED', 'the open hears it')
  const { data: row } = await get(me.team, room.id)
  t.is(row.status, STATUS.CANCELLED)
  t.absent(row.encryptionKey, 'no key on its row')
  t.is(me.device.tasks._running.size, 0, 'and nothing goes on joining')
})

test('join: a cancel from her other device ends a join let in on this one whose room is no longer reached', async (t) => {
  const { me: host, testnet } = await ceroOpen(t)
  const room = await open(host.team, { name: 'clinic' })
  const invite = await cero.invite(room)
  const a = await ceroOpen(t, { testnet })
  const b = await ceroOpen(t, { testnet, phrase: a.me.identity.toPhrase() })
  await waitUntil(() => b.me.database.writable)
  const entering = new Promise((resolve) => {
    const enter = a.me.shared.hold.bind(a.me.shared)
    a.me.shared.hold = async (...args) => {
      await host.close()
      resolve()
      return enter(...args)
    }
  })
  const joining = open(a.me.team, { invite }).catch((e) => e)
  await entering
  await waitUntil(async () => (await get(b.me.team, room.id)).data?.status === STATUS.JOINING)
  t.is(await cero.cancel(b.me, invite), true, 'cancelled there')
  t.is((await joining).code, 'CANCELLED', 'the open here hears it')
  await waitUntil(() => a.me.device.tasks._running.size === 0)
  t.pass('and nothing goes on joining')
})

test('join: a cancel as the app closes reaches onerror with nothing', async (t) => {
  const testnet = await makeTestnet(t)
  const host = await openHandle(t, { testnet })
  const room = await open(host.me.team, { name: 'clinic' })
  const invite = await cero.invite(room, { confirm: true })
  const errors = []
  const { me } = await ceroOpen(t, { testnet, onerror: (err) => errors.push(err) })
  const joining = open(me.team, { invite }).catch((e) => e)
  await nextRequest(room)
  const { storage: local } = me.device
  const read = local.del
  let closing = null
  // the close runs while the cancel lets go of the writer it asked with
  local.del = async function (name, query) {
    if (name === 'joins' && !closing) {
      closing = me.close()
      await waitUntil(() => local.closed)
    }
    return read.call(this, name, query)
  }
  await cero.cancel(me, invite).catch(() => {})
  t.is((await joining).code, 'CANCELLED')
  await closing
  t.alike(
    errors.map((err) => err.code || err.message),
    [],
    'nothing reached onerror'
  )
})

test('Handle: a removal heard as the root closes reaches onerror with nothing', async (t) => {
  const errors = []
  const { me } = await ceroOpen(t, { onerror: (err) => errors.push(err) })
  const room = await open(me.team, { name: 'clinic' })
  // the root closes while the room reads who removed this identity
  room.database.getMember = async () => {
    me.close().catch(() => {})
    await waitUntil(() => me.database.closed)
    return { id: me.identity.id, status: 'removed', by: me.identity.id }
  }
  let ousted = null
  // what the room writes to the root once it read it
  const oust = me.database.set
  me.database.set = function (...args) {
    return (ousted = oust.apply(this, args))
  }
  room.database.emit('update', new Set(['members']))
  await waitUntil(() => ousted !== null)
  await ousted.catch(() => {})
  await waitUntil(() => me.closed)
  t.alike(
    errors.map((err) => err.code || err.message),
    [],
    'nothing reached onerror'
  )
})

test('join: a member opens the room with each new invite at once, asks nothing and spends none', async (t) => {
  const testnet = await makeTestnet(t)
  const host = await openHandle(t, { testnet })
  const room = await open(host.me.team, { name: 'clinic' })
  const { me } = await ceroOpen(t, { testnet })
  const joined = await open(me.team, { invite: await cero.invite(room) })
  t.teardown(() => joined.close().catch(() => {}))
  for (const opts of [{}, { confirm: true }, { reuse: true }]) {
    const code = await cero.invite(room, opts)
    const again = await open(me.team, { invite: code })
    t.is(again, joined, `the same room, ${JSON.stringify(opts)}`)
  }
  t.is((await get(room.invites)).data.length, 3, 'none of the three is spent')
  t.is((await get(room.requests)).data.length, 0, 'and no request reached the room')
  t.is((await get(room.members)).data.length, 2)
})

test('join: a second invite asked while the first join enters waits on it, and every open gets the one handle', async (t) => {
  const testnet = await makeTestnet(t)
  const host = await openHandle(t, { testnet })
  const room = await open(host.me.team, { name: 'clinic' })
  const first = await cero.invite(room)
  const second = await cero.invite(room)
  const { me } = await ceroOpen(t, { testnet })
  let release = null
  const gate = new Promise((resolve) => (release = resolve))
  let entered = 0
  // a join enters the room from its keys by shutting any open copy first
  const enter = me.shared.shut
  me.shared.shut = async function (...args) {
    entered++
    await gate
    return enter.apply(this, args)
  }
  const a = open(me.team, { invite: first })
  await waitUntil(() => entered === 1)
  const b = open(me.team, { invite: second })
  // each open waits on a join task of its own
  await waitUntil(() => me.device.tasks._running.size === 2)
  release()
  const [x, y] = await Promise.all([a, b])
  t.teardown(() => x.close().catch(() => {}))
  t.is(x.id, room.id, 'the first open lands')
  t.is(y, x, 'the second gets the same handle')
  t.is(entered, 1, 'which entered the room once')
  const z = await open(me.team, { id: room.id })
  t.is(z, x, 'and so does a later open by id')
  t.is((await get(me.team, room.id)).data.status, STATUS.IN)
})

// a newer invite waits on an older one that has its reply, which enters: one handle, entered once
test('join: an invite asked once the older one heard its reply waits on it, and the room is entered once', async (t) => {
  const testnet = await makeTestnet(t)
  const host = await openHandle(t, { testnet })
  const room = await open(host.me.team, { name: 'clinic' })
  const first = await cero.invite(room)
  const second = await cero.invite(room)
  const { me } = await ceroOpen(t, { testnet })
  let release = null
  const gate = new Promise((resolve) => (release = resolve))
  let replied = false
  const pair = Pairing.join
  Pairing.join = async function (...args) {
    const reply = await pair.apply(this, args)
    replied = true
    await gate
    return reply
  }
  t.teardown(() => (Pairing.join = pair))
  let entered = 0
  const enter = me.shared.shut
  me.shared.shut = function (...args) {
    entered++
    return enter.apply(this, args)
  }
  const a = open(me.team, { invite: first })
  await waitUntil(() => replied)
  const b = open(me.team, { invite: second })
  await waitUntil(() => me.device.tasks._running.size === 2)
  release()
  const [x, y] = await Promise.all([a, b])
  t.teardown(() => x.close().catch(() => {}))
  t.is(entered, 1, 'the older join entered the room, the newer one did not')
  t.is(y, x, 'and both opens get the one handle')
})

test('join: a cancel takes the request back from the room, and an approve after it lets nobody in', async (t) => {
  const { room, invite, a } = await twins(t)
  const joining = open(a.me.team, { invite }).catch((e) => e)
  const request = await nextRequest(room)
  t.ok(await cero.cancel(a.me, invite))
  t.is((await joining).code, 'CANCELLED')
  await waitUntil(async () => (await get(room.requests)).data.length === 0)
  t.pass('the room no longer lists it')
  t.is((await accept(room, request).catch((e) => e))?.code, 'UNKNOWN', 'nothing left to approve')
  await waitUntil(async () => (await a.me.device.storage.get('asks')).data.length === 0)
  t.is(
    (await get(a.me.team, room.id)).data?.status,
    STATUS.CANCELLED,
    'its row reads cancelled to a launch'
  )
  t.is(
    (await open(a.me.team, { invite }).catch((e) => e))?.code,
    'CANCELLED',
    'and refuses its invite'
  )
})

test('join: an open that timed out completes later, and its row reaches in', async (t) => {
  const { room, invite, a } = await twins(t)
  const err = await a.me.shared.enter('team', { invite, timeout: 300 }).catch((e) => e)
  t.is(err.code, 'TIMEOUT')
  await accept(room, await nextRequest(room))
  await waitUntil(async () => (await get(a.me.team, room.id)).data?.status === STATUS.IN)
  t.pass('in once answered')
})

test('join: an app closed at asking and launched again completes the join', async (t) => {
  const testnet = await makeTestnet(t)
  const host = await openHandle(t, { testnet })
  const room = await open(host.me.team, { name: 'clinic' })
  const invite = await cero.invite(room, { confirm: true })
  const { me, dir } = await ceroOpen(t, { testnet })
  const joining = open(me.team, { invite }).catch((e) => e)
  const request = await nextRequest(room)
  await me.close()
  t.is((await joining).code, 'CLOSED')
  await accept(room, request)
  const again = await cero(dir, spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => again.close().catch(() => {}), { order: 5 })
  await waitUntil(async () => (await get(again.team, room.id)).data?.status === STATUS.IN)
  const joined = await open(again.team, { invite })
  t.is(joined.id, room.id, 'the launch carried it in')
})

test('Handle: second device claims and syncs', async (t) => {
  const testnet = await makeTestnet(t)
  // a phrase brings back an identity a device of it holds: the first device makes it
  const a = await openHandle(t, { testnet })
  const { identity } = a
  await a.me.database.bootstrap({ name: 'a' })
  await put(a.me.messages, { text: 'from-a' })

  const b = await openHandle(t, { testnet, identity, key: a.me.database.key })

  await waitForConnection(a.net)
  await waitForConnection(b.net)

  await b.me.database.bootstrap({ recovering: true })
  t.ok(b.me.database.writable, 'b writable after recovery')

  await waitUntil(async () => {
    const m = await b.me.database.view.get('@cero/members', { id: identity.id })
    return m || null
  })

  await put(b.me.messages, { text: 'from-b' })
  await waitUntil(async () => {
    const { data: list } = await get(a.me.messages)
    return list.find((r) => r.text === 'from-b') ? true : null
  })
  const { data: onA } = await get(a.me.messages)
  t.alike(onA.map((r) => r.text).sort(), ['from-a', 'from-b'])
})

// ─── reader role (can read, cannot write) ────────────────────────────────

test('Handle: reader-role invite can read but cannot write', async (t) => {
  const { room, join } = await hosted(t, 'readers')
  await put(room.messages, { text: 'host-msg' })
  const { room: reader } = await join(await cero.invite(room, { role: 'reader' }))
  await waitUntil(async () => ((await get(reader.messages)).data.length > 0 ? true : null))
  const { data: list } = await get(reader.messages)
  t.is(list[0].text, 'host-msg', 'reader can read host messages')
  await t.exception.all(() => put(reader.messages, { text: 'should fail' }), /not writable/i)
})

test('Handle: a removal rotates the room key, the removed member reads nothing new, late joiners read all', async (t) => {
  const { room, join } = await hosted(t, 'rotation')
  const joinRoom = async () => {
    const { me, room: h } = await join(await cero.invite(room))
    return { h, me }
  }

  await put(room.messages, { text: 'before' })
  const stays = await joinRoom()
  const leaves = await joinRoom()
  const sees = (h, text) =>
    waitUntil(async () => {
      const { data } = await get(h.messages)
      return data.some((r) => r.text === text) ? true : null
    })
  await sees(stays.h, 'before')
  await sees(leaves.h, 'before')

  await del(room.members, leaves.me.id)
  await waitUntil(async () => (await get(room.status)).data.epoch === 1 || null)
  t.pass('the removal opened epoch 1 by itself')

  await put(room.messages, { text: 'after' })
  await sees(stays.h, 'after')
  t.is(stays.h.database.keyring.seq, 1, 'remaining member picked up the epoch')
  const { data: leavesSees } = await get(leaves.h.messages)
  t.alike(
    leavesSees.map((r) => r.text),
    ['before'],
    'removed member never reads post-rotation data'
  )
  t.is(leaves.h.database.keyring.seq, 0, 'removed member has no envelope')

  const late = await joinRoom()
  await sees(late.h, 'before')
  await sees(late.h, 'after')
  // the join itself may trigger a self-healing rotation, so epoch 1 is a lower bound
  t.ok(
    late.h.database.keyring.all().some((e) => e.epoch === 1),
    'join delivered the rotation epoch via confirm'
  )
})

test('Handle: files rotate with the room — cross-member reads, epoch cutoff, legacy passthrough', async (t) => {
  const { room, testnet } = await hosted(t, 'files-rotate')

  // the reader is a proper root + child room: its ROOT key differs from the
  // room key, which is exactly the shape where blob cores must resolve with
  // the room's key (registering them under the root key serves garbage)
  const m = await openHandle(t, { testnet })
  await m.me.database.bootstrap({ name: 'member-root' })
  const member = await open(m.me.team, { invite: await cero.invite(room) })
  t.teardown(() => member.close().catch(() => {}))
  await waitForConnection(m.net)

  const legacyBytes = b4a.from('legacy-file-contents')
  const { data: legacy } = await put(room.files, { data: legacyBytes, type: 'text/plain' })

  // pre-rotation: another member reads a file it did not write, over HTTP —
  // the blob core must resolve with the ROOM key, not the root identity key
  const fetchAs = async (h, id) => {
    const { data: rows } = await get(h.files)
    const row = rows.find((r) => r.id === id)
    if (!row) return null
    const res = await fetch(row.url)
    if (!res.ok) return null
    return b4a.from(new Uint8Array(await res.arrayBuffer()))
  }
  await waitUntil(async () => (await fetchAs(member, legacy.id)) !== null)
  t.alike(await fetchAs(member, legacy.id), legacyBytes, 'cross-member read with the room key')

  const { epoch } = await rotate(room)
  t.is(epoch, 1)
  await waitUntil(async () => member.database.keyring.seq === 1)

  const rotatedBytes = b4a.from('post-rotation-file')
  const { data: rotated } = await put(room.files, { data: rotatedBytes, type: 'text/plain' })
  t.is(rotated.stamp, room.database.keyring.current, 'new files land in the epoch blob core')

  await waitUntil(async () => (await fetchAs(member, rotated.id)) !== null)
  t.alike(await fetchAs(member, rotated.id), rotatedBytes, 'member reads the epoch file via HTTP')
  t.alike(
    await fetchAs(member, legacy.id),
    legacyBytes,
    'legacy file still readable after rotation'
  )

  const { data: memberRows } = await get(member.files)
  const rotatedRow = memberRows.find((r) => r.id === rotated.id)
  t.is(rotatedRow.stamp, room.database.keyring.current, 'file row records its epoch stamp')
})

test('Handle: rotation works on nested child rooms — remove, late join, reopen by id', async (t) => {
  const testnet = await makeTestnet(t)

  const a = await openHandle(t, { testnet })
  await a.me.database.bootstrap({ name: 'a-root' })
  const room = await open(a.me.team, { name: 'clinic' })
  t.teardown(() => room.close().catch(() => {}))

  const joinAsRoot = async () => {
    const peer = await openHandle(t, { testnet })
    await peer.me.database.bootstrap({ name: 'peer-root' })
    const child = await open(peer.me.team, { invite: await cero.invite(room) })
    t.teardown(() => child.close().catch(() => {}))
    return { ...peer, room: child }
  }

  await put(room.messages, { text: 'before' })
  const b = await joinAsRoot()
  await waitForConnection(a.net)

  const sees = (h, text) =>
    waitUntil(async () => {
      const { data } = await get(h.messages)
      return data.some((r) => r.text === text) ? true : null
    })
  await sees(b.room, 'before')

  await del(room.members, b.identity.id)
  const { epoch } = await rotate(room)
  t.is(epoch, 2, 'nested child rotates through the operator, after the removal did')
  await put(room.messages, { text: 'after' })

  // late joiner through a nested child reads everything (confirm delivery)
  const c = await joinAsRoot()
  await sees(c.room, 'before')
  await sees(c.room, 'after')
  // a join after a rotation heals the envelopes, so the epoch may already be past 1
  t.ok(c.room.database.keyring.seq >= 1, 'nested late joiner received the epoch at join')

  const { data: bSees } = await get(b.room.messages)
  t.alike(
    bSees.map((r) => r.text),
    ['before'],
    'removed nested member frozen at the cut'
  )

  // reopen the rotated child by id via the parent's handles row: the row carries its epochs, and
  // local userData primes them too
  const roomId = room.id
  await room.close()
  const reopened = await open(a.me.team, { id: roomId })
  t.teardown(() => reopened.close().catch(() => {}))
  t.ok(reopened.database.keyring.seq >= 1, 'reopened child primed its keyring')
  const { data: reread } = await get(reopened.messages)
  t.alike(reread.map((r) => r.text).sort(), ['after', 'before'], 'reopened child reads every era')
})

test('rotation: a second device by phrase reads a room past its rotation, through the epochs its root carries', async (t) => {
  const a = await ceroOpen(t)
  const room = await open(a.me.team, { name: 'clinic' })
  await put(room.messages, { text: 'pre' })
  await rotate(room)
  await put(room.messages, { text: 'post' })
  const texts = async (r) => (await get(r.messages)).data.map((m) => m.text).sort()

  // nothing in the room's log is sealed to this device: the epoch comes with the root's row
  const b = await ceroOpen(t, { testnet: a.testnet, phrase: a.me.identity.toPhrase() })
  await waitUntil(async () => ((await get(b.me.handles)).data.length === 1 ? true : null))
  const mine = await open(b.me.team, { id: room.id })
  t.teardown(() => mine.close().catch(() => {}))
  await waitUntil(async () => ((await texts(mine)).length === 2 ? true : null))
  t.alike(await texts(mine), ['post', 'pre'], 'reads the era sealed before it existed')

  // seated, the next rotation seals to it directly
  await waitUntil(async () => (mine.database.writable ? true : null))
  await rotate(room)
  await put(room.messages, { text: 'later' })
  await waitUntil(async () => ((await texts(mine)).includes('later') ? true : null))
  t.pass('and reads on from its own envelope')
})

// ─── nested rotation: healer, files, devices, watch ────────────────────────

async function nestedRoom(t, testnet) {
  const a = await openHandle(t, { testnet })
  await a.me.database.bootstrap({ name: 'owner-root' })
  const room = await open(a.me.team, { name: 'clinic' })
  t.teardown(() => room.close().catch(() => {}))
  const joinAsRoot = async () => {
    const peer = await openHandle(t, { testnet })
    await peer.me.database.bootstrap({ name: 'peer-root' })
    const child = await open(peer.me.team, { invite: await cero.invite(room) })
    t.teardown(() => child.close().catch(() => {}))
    return { ...peer, room: child }
  }
  const sees = (h, text) =>
    waitUntil(async () => {
      const { data } = await get(h.messages)
      return data.some((r) => r.text === text) ? true : null
    })
  return { a, room, joinAsRoot, sees }
}

test('Handle: a removal rotates the key as it resolves, and the removed device does not read the next write', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, room, joinAsRoot, sees } = await nestedRoom(t, testnet)

  await put(room.messages, { text: 'pre' })
  const stays = await joinAsRoot()
  const removed = await joinAsRoot()
  await waitForConnection(a.net)
  await sees(stays.room, 'pre')
  await sees(removed.room, 'pre')

  await del(room.members, removed.identity.id)
  t.is((await get(room.status)).data.epoch, 1, 'the key is in place')
  await put(room.messages, { text: 'post' })

  await sees(stays.room, 'post')
  const key = room.database.keyring.current
  t.ok(stays.room.database.keyring.entropy(key), 'a member who stays holds it')
  t.absent(removed.room.database.keyring.entropy(key), 'the removed device does not')
  const { data } = await get(removed.room.messages)
  t.alike(
    data.map((r) => r.text),
    ['pre'],
    'and reads nothing written after'
  )
})

test('Handle: nested healer — soft delete in a rotated child auto-rotates', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, room, joinAsRoot, sees } = await nestedRoom(t, testnet)

  await put(room.messages, { text: 'pre' })
  const b = await joinAsRoot()
  await waitForConnection(a.net)
  await sees(b.room, 'pre')

  await rotate(room) // activates rotation policy on the child
  await waitUntil(() => (b.room.database.keyring.seq === 1 ? true : null))

  await del(room.members, b.identity.id) // soft delete only — no explicit rotate
  await waitUntil(() => (room.database.keyring.seq >= 2 ? true : null))
  t.pass('healer rotated the nested child on its own')

  await put(room.messages, { text: 'post' })
  await new Promise((r) => setTimeout(r, 1500))
  const { data: bSees } = await get(b.room.messages)
  t.absent(
    bSees.some((r) => r.text === 'post'),
    'softly-deleted nested member cannot read past the healed epoch'
  )
})

test('Handle: nested files rotate with the child room', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, room, joinAsRoot } = await nestedRoom(t, testnet)

  const b = await joinAsRoot()
  await waitForConnection(a.net)

  const fetchAs = async (h, id) => {
    const { data: rows } = await get(h.files)
    const row = rows.find((r) => r.id === id)
    if (!row) return null
    const res = await fetch(row.url)
    if (!res.ok) return null
    return b4a.from(new Uint8Array(await res.arrayBuffer()))
  }

  const legacyBytes = b4a.from('nested-legacy-file')
  const { data: legacy } = await put(room.files, { data: legacyBytes, type: 'text/plain' })
  await waitUntil(async () => (await fetchAs(b.room, legacy.id)) !== null)
  t.alike(await fetchAs(b.room, legacy.id), legacyBytes, 'nested cross-member file read')

  await rotate(room)
  await waitUntil(() => (b.room.database.keyring.seq === 1 ? true : null))

  const rotatedBytes = b4a.from('nested-epoch-file')
  const { data: rotated } = await put(room.files, { data: rotatedBytes, type: 'text/plain' })
  t.is(rotated.stamp, room.database.keyring.current, 'nested child writes into its epoch core')

  await waitUntil(async () => (await fetchAs(b.room, rotated.id)) !== null)
  t.alike(await fetchAs(b.room, rotated.id), rotatedBytes, 'nested member reads the epoch file')
  t.alike(await fetchAs(b.room, legacy.id), legacyBytes, 'nested legacy file survives rotation')
})

test('Handle: second device opens a rotated child by id and reads every era', async (t) => {
  const testnet = await makeTestnet(t)
  // a phrase brings back an identity a device of it holds: the first device makes it
  const a = await openHandle(t, { testnet })
  const { identity } = a
  await a.me.database.bootstrap({ name: 'device-1' })
  const room = await open(a.me.team, { name: 'clinic' })
  t.teardown(() => room.close().catch(() => {}))
  await put(room.messages, { text: 'before' })
  await rotate(room)
  await put(room.messages, { text: 'after' })

  const b = await openHandle(t, { testnet, identity, key: a.me.database.key })
  await waitForConnection(a.net)
  await waitForConnection(b.net)
  await b.me.database.bootstrap({ recovering: true })

  // the child's handles row replicates through the root — open by id
  await waitUntil(async () => {
    const { data: rows } = await get(b.me.team)
    return rows.some((r) => r.id === room.id) ? true : null
  })
  const mirror = await open(b.me.team, { id: room.id })
  t.teardown(() => mirror.close().catch(() => {}))

  await waitUntil(async () => {
    const { data } = await get(mirror.messages)
    return data.length === 2 ? true : null
  })
  t.alike(
    (await get(mirror.messages)).data.map((r) => r.text).sort(),
    ['after', 'before'],
    'second device reads both eras from log replay alone'
  )
  t.is(mirror.database.keyring.seq, 1, 'second device hydrated the epoch from announcements')
})

test('Handle: a nested watch stream keeps emitting across a rotation', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, room, joinAsRoot, sees } = await nestedRoom(t, testnet)

  const b = await joinAsRoot()
  await waitForConnection(a.net)
  await put(room.messages, { text: 'pre' })
  await sees(b.room, 'pre')

  const seen = []
  const stream = watch(b.room.messages)
  stream.on('data', ({ data }) => seen.push(data.map((r) => r.text).sort()))
  t.teardown(() => stream.destroy())

  await rotate(room)
  await put(room.messages, { text: 'post' })

  await waitUntil(() => (seen.some((s) => s.includes('post')) ? true : null))
  t.alike(
    seen[seen.length - 1],
    ['post', 'pre'],
    'watch delivered post-rotation rows without interruption'
  )
})

test('Handle: subscriptions are rotation-transparent — watch, hooks, removed stays silent', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, room, joinAsRoot, sees } = await nestedRoom(t, testnet)

  const b = await joinAsRoot()
  const removed = await joinAsRoot()
  await waitForConnection(a.net)
  await put(room.messages, { text: 'pre' })
  await sees(b.room, 'pre')
  await sees(removed.room, 'pre')

  // live subscriptions opened BEFORE the rotation, on three different peers
  const batches = []
  const changeStream = watch(b.room.messages, { changes: true })
  changeStream.on('data', (batch) => batches.push(batch))
  t.teardown(() => changeStream.destroy())

  const hookRows = []
  const offAfter = hook(room.messages, { after: ({ row }) => hookRows.push(row.text) })
  t.teardown(offAfter)

  const removedSeen = []
  const removedErrors = []
  const removedStream = watch(removed.room.messages)
  removedStream.on('data', ({ data }) => removedSeen.push(data.length))
  removedStream.on('error', (e) => removedErrors.push(e))
  t.teardown(() => removedStream.destroy())
  await waitUntil(() => (removedSeen.length > 0 ? true : null))

  await del(room.members, removed.identity.id)
  await rotate(room)
  await put(room.messages, { text: 'post' })

  // rotator-side hook fired for the post-rotation write, uninterrupted
  await waitUntil(() => (hookRows.includes('post') ? true : null))
  t.pass('after() hook kept firing across the rotation')

  // member-side changes stream delivered the post-rotation row
  await waitUntil(() =>
    batches.some((batch) => batch.changes?.some((c) => c.next?.text === 'post')) ? true : null
  )
  t.pass('watch delivered post-rotation rows without resubscribing')

  // the removed member's stream is ALIVE and SILENT — no error, no new data
  await new Promise((r) => setTimeout(r, 1500))
  t.is(removedErrors.length, 0, 'removed member stream emitted no error')
  t.absent(removedStream.destroyed, 'removed member stream is still open')
  t.is(
    Math.max(...removedSeen),
    1,
    'removed member stream never saw past the cut — silent, not broken'
  )
})

test('Handle: removal is observable — observers get the delete, the victim is notified', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, room, joinAsRoot, sees } = await nestedRoom(t, testnet)

  const victim = await joinAsRoot()
  const observer = await joinAsRoot()
  await waitForConnection(a.net)
  await put(room.messages, { text: 'pre' })
  await sees(victim.room, 'pre')
  await sees(observer.room, 'pre')
  await waitUntil(async () => ((await get(observer.room.members)).data.length === 3 ? true : null))

  // an observer receives a removal as an ordinary delete: { prev: row, next: null }
  const deleted = []
  const feed = watch(observer.room.members, { changes: true })
  feed.on('data', (batch) => {
    for (const c of batch.changes) if (c.next === null) deleted.push(c.prev.id)
  })
  t.teardown(() => feed.destroy())

  // ORDERING GUARANTEE: del-member is appended before the rotation, under the
  // epoch the victim can still read, so their own members watch reports the
  // removal. This is the signal an app renders as "you were removed" — batching
  // removal and rotation into one epoch would make removed members go silently
  // dark with no signal at all.
  const snapshots = []
  const own = watch(victim.room.members)
  own.on('data', ({ data }) => snapshots.push(data.map((m) => m.id)))
  t.teardown(() => own.destroy())
  await waitUntil(() => (snapshots.length > 0 ? true : null))

  await del(room.members, victim.identity.id)
  await rotate(room)
  await put(room.messages, { text: 'post' })

  await waitUntil(() => (deleted.includes(victim.identity.id) ? true : null))
  t.pass('observer received the removal as a change with no next')

  await waitUntil(() => (snapshots.some((s) => !s.includes(victim.identity.id)) ? true : null))
  t.pass('the removed member was notified of their own removal before the cut')
  t.absent(own.destroyed, 'and their stream stays open — silent, not broken')
})

test('Handle: removal fires unwritable on the victim and apply on observers', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, room, joinAsRoot, sees } = await nestedRoom(t, testnet)

  const victim = await joinAsRoot()
  const observer = await joinAsRoot()
  await waitForConnection(a.net)
  await put(room.messages, { text: 'pre' })
  await sees(victim.room, 'pre')
  await sees(observer.room, 'pre')
  await waitUntil(() => (victim.room.database.writable ? true : null))

  // the victim gets an explicit signal instead of having to scan `members`
  let lostAccess = false
  victim.room.database.on('unwritable', () => {
    lostAccess = true
  })

  // hooks are an app-data rule: membership moves through the builtin routes, which run
  // none, so the apply event is what tells an observer about a removal
  const applied = []
  const onApply = ({ op, name, row }) => {
    if (op === 'del' && name === 'member') applied.push(row.id)
  }
  observer.room.database.on('apply', onApply)
  const off = () => observer.room.database.off('apply', onApply)
  t.teardown(off)
  let afterFired = false
  t.teardown(
    hook(
      observer.room.members,
      { after: () => (afterFired = true) },
      { signal: observer.me.signal }
    )
  )

  await del(room.members, victim.identity.id)
  await rotate(room)

  await waitUntil(() => (lostAccess ? true : null))
  t.pass('victim received unwritable when their access ended')
  t.absent(victim.room.database.writable, 'and the store reports it as state too')

  await waitUntil(() => (applied.includes(victim.identity.id) ? true : null))
  t.pass('observer saw the replicated removal via the apply event')
  await waitUntil(() => afterFired || null)
  t.pass('after() fires on the replicated removal of a member row')
})

test('Handle: a re-invited removed member reads the gap era (documented semantics)', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, room, joinAsRoot, sees } = await nestedRoom(t, testnet)

  const bob = await joinAsRoot()
  await waitForConnection(a.net)
  await put(room.messages, { text: 'before' })
  await sees(bob.room, 'before')

  await del(room.members, bob.identity.id)
  await rotate(room)
  await put(room.messages, { text: 'gossip-about-bob' })
  await new Promise((r) => setTimeout(r, 1000))
  t.absent(
    (await get(bob.room.messages)).data.some((r) => r.text === 'gossip-about-bob'),
    'removed bob cannot read the gap while excluded'
  )
  await waitUntil(async () => {
    const { data } = await get(room.devices)
    return data.every((d) => d.memberId !== bob.identity.id) ? true : null
  })
  t.pass('removal swept the member device rows')

  // re-inviting is FULL re-trust: the idempotent-join shortcut detects the
  // dead membership, discards the revoked session, runs a real pairing, and
  // the join delivers every epoch secret — the re-admitted member reads the
  // era they were excluded from, by design
  const bob2 = await open(bob.me.team, { invite: await cero.invite(room) })
  t.teardown(() => bob2.close().catch(() => {}))
  await waitUntil(async () => {
    const { data } = await get(bob2.messages)
    return data.some((r) => r.text === 'gossip-about-bob') ? true : null
  })
  t.pass('re-invited member reads the excluded era — re-inviting means full re-trust')
})

test('Handle: an invite minted before a rotation still works after it', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, room, sees } = await nestedRoom(t, testnet)

  await put(room.messages, { text: 'before' })
  const invite = await cero.invite(room) // minted at epoch 0
  await rotate(room)
  await put(room.messages, { text: 'after' })

  const peer = await openHandle(t, { testnet })
  await peer.me.database.bootstrap({ name: 'late' })
  const joined = await open(peer.me.team, { invite }) // redeemed at epoch 1
  t.teardown(() => joined.close().catch(() => {}))
  await waitForConnection(a.net)

  await sees(joined, 'before')
  await sees(joined, 'after')
  // a join after a rotation heals the envelopes, so the epoch may already be past 1
  t.ok(joined.database.keyring.seq >= 1, 'confirm delivered the epochs current at accept time')
})

test('Handle: self-removal in a rotated room — the healer cuts the leaver off', async (t) => {
  const testnet = await makeTestnet(t)
  const { a, room, joinAsRoot, sees } = await nestedRoom(t, testnet)

  const leaver = await joinAsRoot()
  await waitForConnection(a.net)
  await put(room.messages, { text: 'pre' })
  await sees(leaver.room, 'pre')

  await rotate(room) // activate rotation policy
  await waitUntil(() => (leaver.room.database.keyring.seq === 1 ? true : null))

  // the member removes THEMSELVES (allowed) — the admin's healer must rotate
  await del(leaver.room.members, leaver.identity.id)
  await waitUntil(() => (room.database.keyring.seq >= 2 ? true : null))

  await put(room.messages, { text: 'post-departure' })
  await new Promise((r) => setTimeout(r, 1500))
  t.absent(
    (await get(leaver.room.messages)).data.some((r) => r.text === 'post-departure'),
    'self-removed member cannot read past the healed epoch'
  )
})

test('Handle: sibling rooms rotate independently under one root', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await openHandle(t, { testnet })
  await a.me.database.bootstrap({ name: 'root' })
  const clinic = await open(a.me.team, { name: 'clinic' })
  const admin = await open(a.me.team, { name: 'admin' })
  t.teardown(() => Promise.all([clinic.close(), admin.close()]).catch(() => {}))

  await put(clinic.messages, { text: 'clinic-pre' })
  await put(admin.messages, { text: 'admin-only' })

  const { epoch } = await rotate(clinic)
  t.is(epoch, 1)
  await put(clinic.messages, { text: 'clinic-post' })

  t.is(admin.database.keyring.seq, 0, 'sibling room untouched by the rotation')
  t.unlike(
    clinic.database.encryptionKey,
    admin.database.encryptionKey,
    'sibling rooms keep distinct keys'
  )
  t.alike(
    (await get(clinic.messages)).data.map((r) => r.text).sort(),
    ['clinic-post', 'clinic-pre'],
    'rotated room reads both eras'
  )
  t.alike(
    (await get(admin.messages)).data.map((r) => r.text),
    ['admin-only'],
    'sibling room unaffected'
  )
})

// ─── invite + join (different identity, multi-user) ───────────────────────

test('Handle: an invite admits a member atomically, whose writes reach the host', async (t) => {
  const { room, join } = await hosted(t, 'admission')
  await put(room.messages, { text: 'from-host' })
  const { room: joiner } = await join(await cero.invite(room, { role: 'member', ttl: 60_000 }))
  await waitUntil(() => joiner.database.writable)
  await put(joiner.messages, { text: 'from-joiner' })
  await waitUntil(async () => {
    const { data: list } = await get(room.messages)
    return list.find((r) => r.text === 'from-joiner') ? true : null
  })
  const { data: onHost } = await get(room.messages)
  t.alike(onHost.map((r) => r.text).sort(), ['from-host', 'from-joiner'])
})

test('Handle: revoke makes the invite un-joinable', async (t) => {
  const { room, join } = await hosted(t, 'revoked')
  const inviteStr = await cero.invite(room, { role: 'member', ttl: 60_000 })
  t.is(await cero.revoke(room, inviteStr), true, 'revoke returns true the first time')
  t.is(await cero.revoke(room, inviteStr), false, 'revoke returns false the second time')
  await t.exception.all(join(inviteStr), /DENIED/)
})

test('Handle: revoke takes the id a room.invites row holds as well as the code', async (t) => {
  const { room, join } = await hosted(t, 'revoked')
  const code = await cero.invite(room, { role: 'member', ttl: 60_000 })
  const { data: rows } = await get(room.invites)
  t.is(await cero.revoke(room, rows[0].id), true, 'revoked by its id')
  t.is(await cero.revoke(room, code), false, 'and the code finds nothing left')
  await t.exception.all(join(code), /DENIED/)
})

// ─── Phase 4: root getter + coreKey→handle registry ──────────────────────────

test('Handle: root getter — root returns self, child returns the root', async (t) => {
  const { me } = await openHandle(t)
  await me.database.bootstrap({ name: 'desktop' })
  // the root is the private context every context enters from; a room's database follows its database
  t.is(me.entry.me, me, 'root handle is its own root')

  const child = await open(me.team, { name: 'T' })
  t.teardown(() => child.close().catch(() => {}))
  t.is(child.entry.me, me, 'child resolves to the top handle')
  t.is(child.database.parent, me.database, 'parent is still the direct parent')
})

// a database's own log is never served: only the files a context read are in the registry
test('Handle: root owns the registry of the files it serves', async (t) => {
  const { me } = await openHandle(t, { opts: { maxIdleOpen: 0 } })
  await me.database.bootstrap({ name: 'desktop' })
  const child = await open(me.team, { name: 'T' })

  const { data: file } = await put(child.files, { data: b4a.from('hi'), type: 'text/plain' })
  const { coreKey, blobId } = decodeId(file.id)
  const asked = { blob: blobId, type: 'text/plain' }
  const fs = me.device.files
  t.ok(await fs.resolve(coreKey, asked), "the child's file is registered on the root")
  t.absent(me.device.served.has(b4a.toHex(child.database.key)), 'its database core is not')
  // the registry is the device's, which a shared context does not hold
  t.exception.all(() => child.device, /no device/, 'only the root carries the registry')

  await child.close()
  t.is(await fs.resolve(coreKey, asked), null, 'unregistered on close')
})

test('Handle: a file id naming the database core registers nothing', async (t) => {
  const { me } = await openHandle(t)
  await me.database.bootstrap({ name: 'desktop' })
  const room = await open(me.team, { name: 'T' })
  t.teardown(() => room.close().catch(() => {}))

  // anyone who may write can plant this id in a files row: the log must never become servable
  const blobId = { blockOffset: 0, blockLength: 1, byteOffset: 0, byteLength: 3 }
  const id = encodeId(room.database.key, blobId, 'text/plain')
  await room.database.call('add-file', { id, name: 'hi', stamp: 0, from: null })
  t.ok((await get(room.files, id)).data, 'the row is read')

  const asked = { blob: blobId, type: 'text/plain' }
  t.is(await me.device.files.resolve(room.database.key, asked), null, 'and opens no core')
})

test('Handle: each created room gets its own random encryption key', async (t) => {
  const { me, identity } = await openHandle(t)
  await me.database.bootstrap({ name: 'desktop' })

  const a = await open(me.team, { name: 'A' })
  const b = await open(me.team, { name: 'B' })
  t.teardown(() => Promise.all([a.close(), b.close()]).catch(() => {}))

  t.unlike(a.database.encryptionKey, b.database.encryptionKey, 'rooms do not share a key')
  t.unlike(a.database.encryptionKey, identity.encryptionKey, 'room key is not the identity key')
  t.unlike(b.database.encryptionKey, identity.encryptionKey, 'room key is not the identity key')
  t.alike(me.database.encryptionKey, identity.encryptionKey, 'root stays seed-derived for recovery')
})

// ─── Phase 4: fileServer ──────────────────────────────────────────────────────

test('Handle: fileServer listens on the root and serves files only', async (t) => {
  const { me } = await openHandle(t)
  await me.database.bootstrap({ name: 'desktop' })
  const room = await open(me.team, { name: 'T' })
  t.teardown(() => room.close().catch(() => {}))

  const fs = me.device.files
  t.is(me.device.files, fs, 'same lazily-constructed instance')
  t.ok(fs.port > 0, 'listening on a port')

  const { data: file } = await put(room.files, { data: b4a.from('hi'), type: 'text/plain' })
  const { coreKey, blobId } = decodeId(file.id)
  const resolved = await fs.resolve(coreKey, { blob: blobId, type: 'text/plain' })
  t.ok(resolved, 'a file resolves')
  t.alike(resolved.key, coreKey, 'echoing the coreKey back as key')

  t.is(await fs.resolve(room.database.key, {}), null, 'the database log does not')
  t.is(await fs.resolve(me.database.key, {}), null, 'nor your own')
  const stranger = new Identity()
  await stranger.ready()
  t.is(await fs.resolve(stranger.publicKey, {}), null, 'nor does an unknown core')
})

test('Handle: fileServer closes with the root', async (t) => {
  const { me } = await openHandle(t)
  await me.database.bootstrap({ name: 'desktop' })
  const fs = me.device.files
  t.ok(fs.port > 0)
  await me.close()
  t.is(fs.server.server, null, 'fileServer dropped on close')
})

// ─── Phase 4: blobs ───────────────────────────────────────────────────────────

test('Handle: blobs — lazy, per-handle, round-trips bytes', async (t) => {
  const { me } = await openHandle(t)
  await me.database.bootstrap({ name: 'desktop' })

  // the blob core its files are written to, made on the first write
  const b = await me.files.store._writing()
  t.is(await me.files.store._writing(), b, 'same lazily-constructed instance')
  await b.ready()

  const bytes = b4a.from('hello blobs')
  const blobId = await b.put(bytes)
  const back = await b.get(blobId)
  t.alike(back, bytes, 'put → get round-trips')
  t.ok(b.key, 'exposes its blob core key')
})

// ─── Phase 4: files put/get ───────────────────────────────────────────────────

test('files: put(handle.files, { data, type }) uploads and returns a resolved file', async (t) => {
  const { me } = await openHandle(t)

  const data = b4a.from('a tiny png')
  const { data: file } = await put(me.files, { data, type: 'image/png', name: 'pic.png' })

  t.is(file.name, 'pic.png', 'echoes the declared name')
  t.is(file.type, 'image/png', 'carries the mimetype')
  t.is(file.size, data.byteLength, 'size = byteLength')
  t.ok(file.id, 'durable id')
  t.ok(file.url.startsWith('http'), 'ephemeral url from the file server')

  const { data: row } = await get(me.files, file.id)
  t.is(row.id, file.id, 'the row id IS the file id')
  t.is(row.name, 'pic.png')
})

test('files: the bytes of a file no reachable device holds are waited for so long, then TIMEOUT', async (t) => {
  const { me } = await openHandle(t)
  const { data: file } = await put(me.files, { data: b4a.from('a tiny png'), type: 'image/png' })
  const { blobId } = decodeId(file.id)
  const blobs = await me.files.store._writing()
  await blobs.hyperblobs.core.clear(blobId.blockOffset, blobId.blockOffset + blobId.blockLength)
  const limit = WAITS.file
  WAITS.file = 50
  t.teardown(() => {
    WAITS.file = limit
  })
  const err = await me.files.store.bytes(file.id).catch((e) => e)
  t.is(err.code, 'TIMEOUT', 'the copy gives up, to be tried again')
})

// ─── Phase 4: file() field resolution on get/watch ───────────────────────────

test('files: set(profile, { avatar: file.id }) → get(profile) yields avatar as a resolved file', async (t) => {
  const { me } = await openHandle(t)

  const { data: file } = await put(me.files, {
    data: b4a.from('AV'),
    type: 'image/png',
    name: 'a.png'
  })
  await set(me.profile, { name: 'jb', avatar: file.id })

  const { data: profile } = await get(me.profile)
  t.is(typeof profile.avatar, 'object', 'avatar resolved, not a bare id')
  t.is(profile.avatar.id, file.id)
  t.is(profile.avatar.type, 'image/png')
  t.is(profile.avatar.size, 2)
  t.ok(profile.avatar.url.startsWith('http'), 'url derived from the id, no files lookup')
})

test('files: get(handle.files, id) resolves a single file row', async (t) => {
  const { me } = await openHandle(t)

  const { data: file } = await put(me.files, {
    data: b4a.from('one'),
    type: 'text/plain',
    name: 'o.txt'
  })
  const { data } = await get(me.files, file.id)
  t.is(data.id, file.id)
  t.is(data.name, 'o.txt')
  t.is(data.type, 'text/plain')
  t.is(data.size, 3)
  t.ok(data.url.startsWith('http'))
})

// ─── Phase 4: WRITE gate ──────────────────────────────────────────────────────

test('Handle: me.topics reads one row by id, as a collection does', async (t) => {
  const { me } = await ceroOpen(t)
  await open(me.team, { name: 'clinic' })
  await waitUntil(async () => (await get(me.topics)).data.length === 1)
  const [row] = (await get(me.topics)).data
  t.alike((await get(me.topics, row.id)).data, row, 'a topic by its id')
  t.alike((await get(me.topics, { name: 'clinic' })).data, [row], 'a filter still lists')
  t.is((await get(me.topics, 'unknown')).data, null, 'an unknown topic reads null')
})

test('files: a reader cannot add a file', async (t) => {
  const { room, join } = await hosted(t, 'files')
  const { room: reader } = await join(await cero.invite(room, { role: 'reader' }))
  await waitUntil(async () => ((await get(reader.members)).data.length > 0 ? true : null))
  await t.exception.all(
    put(reader.files, { data: b4a.from('nope'), type: 'text/plain', name: 'x.txt' }),
    /not writable/i,
    'a reader is refused'
  )
  const { data } = await get(reader.files)
  t.is(data.length, 0, 'no file row landed')
})

test('files: a file resolves in its own handle whatever a room on the device does', async (t) => {
  const { me } = await openHandle(t)
  const read = async (id) => {
    const res = await fetch((await get(me.files, id)).data.url)
    return res.ok ? b4a.toString(b4a.from(new Uint8Array(await res.arrayBuffer()))) : null
  }
  const { data: file } = await put(me.files, { data: b4a.from('root file'), type: 'text/plain' })
  const room = await open(me.team, { name: 'r' })
  await put(room.files, { data: b4a.from('room file'), type: 'text/plain' })
  t.is(await read(file.id), 'root file', 'while a room holds files too')
  await room.close()
  t.is(await read(file.id), 'root file', 'and once the room closed')
})

test("files: a row naming another member's blob with the wrong epoch leaves that member's file readable", async (t) => {
  const { room, join } = await hosted(t, 'files')
  const { room: mallory } = await join(await cero.invite(room))
  const { room: olive } = await join(await cero.invite(room))
  await rotate(room)
  await waitUntil(() => olive.database.keyring.seq === 1 && mallory.database.keyring.seq === 1)
  const want = 'the host file after the rotation'
  const { data: real } = await put(room.files, { data: b4a.from(want), type: 'text/plain' })

  // the same core and blob under another type, stamped with the base epoch
  await waitUntil(async () => (await get(mallory.files, real.id)).data)
  const { coreKey, blobId } = decodeId(real.id)
  const forged = encodeId(coreKey, blobId, 'text/html')
  await mallory.database.call('add-file', { id: forged, name: 'hi', stamp: 0, from: null })

  // olive reads the forged row first
  await waitUntil(async () => (await get(olive.files, forged)).data)
  await waitUntil(async () => (await get(olive.files, real.id)).data)
  const { data: row } = await get(olive.files, real.id)
  const read = await waitUntil(async () => {
    const res = await fetch(row.url)
    return res.ok ? b4a.toString(b4a.from(new Uint8Array(await res.arrayBuffer()))) : null
  })
  t.is(read, want, 'the host file decrypts on olive')
})

test("files: a row whose type no header carries leaves another member's untyped file readable", async (t) => {
  const { room, join } = await hosted(t, 'files')
  const { room: mallory } = await join(await cero.invite(room))
  const { room: olive } = await join(await cero.invite(room))
  await rotate(room)
  await waitUntil(() => olive.database.keyring.seq === 1 && mallory.database.keyring.seq === 1)
  const want = 'the host file after the rotation'
  const { data: real } = await put(room.files, { data: b4a.from(want), type: '' })

  // the same core and blob under the type '\x01', served as '' like the real one, stamped with the base epoch
  await waitUntil(async () => (await get(mallory.files, real.id)).data)
  const { coreKey, blobId } = decodeId(real.id)
  const bytes = z32.decode(encodeId(coreKey, blobId, 'x'))
  bytes[bytes.length - 1] = 1
  const forged = z32.encode(bytes)
  await mallory.database.call('add-file', { id: forged, name: 'hi', stamp: 0, from: null })

  // olive reads the forged row first
  await waitUntil(async () => (await get(olive.files, forged)).data)
  await waitUntil(async () => (await get(olive.files, real.id)).data)
  const { data: row } = await get(olive.files, real.id)
  const read = await waitUntil(async () => {
    const res = await fetch(row.url)
    return res.ok ? b4a.toString(b4a.from(new Uint8Array(await res.arrayBuffer()))) : null
  })
  t.is(read, want, 'the host file decrypts on olive')
})

test("files: a stored type a header cannot carry serves another member's file", async (t) => {
  const { room, join } = await hosted(t, 'files')
  const { room: olive } = await join(await cero.invite(room))
  const want = 'an earlier build stored it'
  const { data: file } = await put(room.files, { data: b4a.from(want), type: 'x' })
  // the same blob under the type '\x01', as an earlier build could have stored it
  const bytes = z32.decode(file.id)
  bytes[bytes.length - 1] = 1
  const id = z32.encode(bytes)
  await room.database.call('add-file', { id, name: null, stamp: 0, from: null })

  const { data: row } = await waitUntil(async () => {
    const got = await get(olive.files, id)
    return got.data && got
  })
  const read = await waitUntil(async () => {
    const res = await fetch(row.url)
    return res.ok ? b4a.toString(b4a.from(new Uint8Array(await res.arrayBuffer()))) : null
  }, 10000).catch(() => null)
  t.is(read, want, 'the bytes decrypt on olive')
})

test('files: reading its own files adds nothing to the root registry', async (t) => {
  const { me } = await openHandle(t)
  await me.database.bootstrap({ name: 'desktop' })
  const { data: first } = await put(me.files, { data: b4a.from('0'), type: 'text/plain' })
  await get(me.files, first.id)
  const size = me.device.served.size
  for (let i = 1; i < 20; i++) await put(me.files, { data: b4a.from(`${i}`), type: 'text/plain' })
  const { data: rows } = await get(me.files)
  t.is(rows.length, 20, 'every file read')
  t.is(me.device.served.size, size, 'one entry for the core, none per file')
})

test('files: a first file put in a tx leaves the file server as its room closes', async (t) => {
  const { me } = await openHandle(t, { opts: { maxIdleOpen: 0 } })
  const room = await open(me.team, { name: 'T' })
  const { url } = await cero.transact(
    room,
    async (tx) => (await put(tx.files, { data: b4a.from('x'), type: 'text/plain' })).data
  )
  const served = async () => {
    const res = await fetch(url)
    await res.arrayBuffer()
    return res.status
  }
  t.is(await served(), 200, 'served while the room is open')
  await room.close()
  t.is(await served(), 404, 'its blob core is not served once the room closed')
})

test('watch: changes carry file fields resolved on both sides', async (t) => {
  const { me } = await openHandle(t)

  const stream = watch(me.profile, { changes: true })
  const batches = []
  stream.on('data', (b) => batches.push(b))
  await waitUntil(() => batches.length >= 1)

  const { data: file } = await put(me.files, {
    data: b4a.from('AV'),
    type: 'image/png',
    name: 'a.png'
  })
  await set(me.profile, { name: 'jb', avatar: file.id })
  await waitUntil(() => {
    const last = batches[batches.length - 1]
    return last && !last.reset && last.changes.some((c) => c.next?.name === 'jb')
  })

  const delta = batches[batches.length - 1].changes.find((c) => c.next?.name === 'jb')
  t.is(delta.next.avatar.id, file.id, 'file field resolved on next')
  t.is(delta.next.avatar.type, 'image/png')
  t.ok(delta.next.avatar.url.startsWith('http'), 'url resolved')

  await set(me.profile, { name: 'jb2' })
  await waitUntil(() => {
    const last = batches[batches.length - 1]
    return last.changes.some((c) => c.next?.name === 'jb2')
  })
  const upd = batches[batches.length - 1].changes.find((c) => c.next?.name === 'jb2')
  t.is(upd.prev.name, 'jb', 'prev side present')
  t.is(upd.prev.avatar?.id, file.id, 'file field resolved on prev too')
  stream.destroy()
})

test('Handle: open by id while its create is still in flight shares the child', async (t) => {
  const { me } = await openHandle(t)
  await me.database.bootstrap()

  // The add-handle row lands mid-create, so a watcher can see the id before
  // create resolves. That open must share the in-flight child — a duplicate
  // Handle over the same core deadlocks in ready().
  const seen = new Promise((resolve) => {
    const stream = watch(me.team)
    stream.on('data', ({ data }) => {
      if (data.length) {
        stream.destroy()
        resolve(data[0].id)
      }
    })
    t.teardown(() => stream.destroy())
  })

  const creating = open(me.team, { name: 'race' })
  const id = await seen
  const reopened = await Promise.race([
    open(me.team, { id }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('open-by-id hung')), 15000))
  ])
  const created = await creating
  t.teardown(() => created.close().catch(() => {}))

  t.is(reopened, created, 'concurrent open shares the in-flight create')
  const { data: mine } = await get(created.members, me.id)
  t.is(mine.role, 'owner', 'creator member row intact')
})

test('Handle: an invite to a room this device is in opens it from its one row, no list read', async (t) => {
  const { me } = await ceroOpen(t)
  const room = await open(me.team, { name: 'known' })
  await open(me.team, { name: 'other' })
  const invite = await cero.invite(room)

  const reads = []
  const read = me.database.get.bind(me.database)
  me.database.get = (name, query) => {
    if (name === 'handles') reads.push(query)
    return read(name, query)
  }
  const again = await open(me.team, { invite })
  t.is(again.id, room.id, 'the room it is in')
  t.ok(reads.includes(room.id), 'its row read by id')
  t.alike(
    reads.filter((query) => typeof query !== 'string'),
    [],
    'and no list of the handles'
  )
})

// ─── devices: a room is told which device keys of an identity are out ──────

const asked = (me) =>
  waitUntil(
    async () => (await get(me.requests)).data.find((r) => r.status === STATUS.ASKING) || null
  )

// a new device linked from `from`, accepted there
async function linkTo(t, from, opts) {
  const invite = await cero.invite(from.me)
  const linking = ceroOpen(t, { testnet: from.testnet, invite, ...opts })
  await cero.accept(from.me, await asked(from.me))
  return linking
}

const deviceKey = (peer) => peer.me.identity.device.publicKey
const names = (keys, key) => keys.some((k) => b4a.equals(k, key))
const seats = (me, n) => waitUntil(async () => (await get(me.devices)).data.length === n)
const sits = async (room, peer) =>
  (await get(room.devices)).data.some((row) => row.key && b4a.equals(row.key, deviceKey(peer)))
// what a room was told of the identity's device keys, once it names the removed one
const toldOf = (room, removed) =>
  waitUntil(async () => {
    const told = await keysOf(room.database, room.identity.id)
    return names(told.removed, deviceKey(removed)) ? told : null
  })

test('devices: a phone removed in the root is told to each open room once, with the keys removed and those that stand, and not again at the next open', async (t) => {
  const a = await ceroOpen(t)
  const rooms = [await open(a.me.team, { name: 'clinic' }), await open(a.me.team, { name: 'lab' })]
  const phone = await linkTo(t, a)
  await seats(a.me, 2)
  const before = rooms.map((room) => room.database.length)

  await del(a.me.devices, phone.me.device.id)
  for (const room of rooms) {
    const told = await toldOf(room, phone)
    t.alike(told.removed, [deviceKey(phone)], 'the key removed')
    t.alike(told.standing, [deviceKey(a)], 'and the one that stands')
  }
  await a.me.sync()
  const once = before.map((length) => length + 2)
  t.alike(
    rooms.map((room) => room.database.length),
    once,
    'one revoke in each, and the rotation it carries'
  )

  const ids = rooms.map((room) => room.id)
  await a.me.close()
  const again = await cero(a.dir, spec, { bootstrap: a.testnet.bootstrap })
  t.teardown(() => again.close().catch(() => {}), { order: 1 })
  for (const [i, id] of ids.entries()) {
    const room = await open(again.team, { id })
    await again.sync()
    t.is(room.database.length, once[i], 'and none at the next open')
  }
})

test('devices: an app closed as a rotation is carried to the root reports nothing', async (t) => {
  const errors = []
  const a = await ceroOpen(t, { onerror: (err) => errors.push(err) })
  const room = await open(a.me.team, { name: 'clinic' })
  const phone = await linkTo(t, a)
  await seats(a.me, 2)
  // the app closes between the last read of the carry and its write
  const { database: store } = a.me
  const rotated = store.hasRotated.bind(store)
  let closing = null
  store.hasRotated = async () => {
    const yes = await rotated()
    closing ||= a.me.close()
    await closing
    return yes
  }
  await del(a.me.devices, phone.me.device.id)
  await waitUntil(() => closing !== null)
  await closing
  const reported = await waitUntil(() => errors.length > 0, 500).then(
    () => true,
    () => false
  )
  t.absent(reported, 'nothing reported')

  const carried = async (me) => {
    const { epochs } = (await me.database.get('handles', room.id)).data
    return epochs ? c.decode(epochEntries, epochs).length : 0
  }
  const again = await cero(a.dir, spec, { bootstrap: a.testnet.bootstrap })
  t.teardown(() => again.close().catch(() => {}), { order: 1 })
  const reopened = await open(again.team, { id: room.id })
  await again.sync()
  await waitUntil(() => reopened.database.keyring.seq > 0)
  await waitUntil(async () => (await carried(again)) === reopened.database.keyring.all().length)
  t.pass('at the next open the room rotates and its key is carried to the root')
})

test('devices: a device the removed phone had linked keeps its seat, and opens a room it never sat in', async (t) => {
  const a = await ceroOpen(t)
  const sat = await open(a.me.team, { name: 'clinic' })
  const other = await open(a.me.team, { name: 'lab' })
  const phone = await linkTo(t, a)
  const tablet = await linkTo(t, phone)
  await seats(a.me, 3)
  const mine = await open(tablet.me.team, { id: sat.id })
  await waitUntil(() => mine.database.writable)

  await del(a.me.devices, phone.me.device.id)
  for (const room of [sat, other]) {
    const told = await toldOf(room, phone)
    t.ok(names(told.standing, deviceKey(tablet)), 'the room is told it stands')
  }
  t.ok(await sits(sat, tablet), 'it keeps its seat')
  await put(mine.messages, { text: 'still here' })
  await waitUntil(async () => (await get(sat.messages)).data.length === 1)
  const late = await open(tablet.me.team, { id: other.id })
  await waitUntil(() => late.database.writable)
  await waitUntil(() => sits(other, tablet))
  t.pass('and takes one in a room it never sat in')
})

test('devices: a removed device that never sat in a room takes no seat there once the room was told', async (t) => {
  const a = await ceroOpen(t)
  const room = await open(a.me.team, { name: 'clinic' })
  const phone = await linkTo(t, a)
  await waitUntil(async () => (await get(phone.me.team)).data.length === 1)

  await del(a.me.devices, phone.me.device.id)
  await toldOf(room, phone)
  await t.exception(open(phone.me.team, { id: room.id }))
  t.absent(await sits(room, phone), 'it has no seat')
})

test('devices: a removed device that never sat in a room holds no key the room writes under once it is told, and a device linked after rotates nothing', async (t) => {
  const a = await ceroOpen(t)
  const room = await open(a.me.team, { name: 'clinic' })
  const phone = await linkTo(t, a)
  const row = () => phone.me.database.get('handles', room.id).then((res) => res.data)
  await waitUntil(async () => (await row())?.encryptionKey)
  const held = (await row()).encryptionKey
  t.alike(held, room.database.encryptionKey, 'the root handed the phone the room key')

  await del(a.me.devices, phone.me.device.id)
  await toldOf(room, phone)
  await put(room.messages, { text: 'post' })
  t.is(room.database.keyring.seq, 1, 'the room writes under a key minted after the removal')

  const tablet = await linkTo(t, a)
  const told = () => keysOf(room.database, room.identity.id)
  await waitUntil(async () => names((await told()).standing, deviceKey(tablet)))
  await put(room.messages, { text: 'later' })
  t.is(room.database.keyring.seq, 1, 'a room told only of a new device keeps its key')
})

test('devices: a removed device that never sat in a room, of a member who may not remove, is rotated out by one who may', async (t) => {
  const { room, join, testnet } = await hosted(t, 'clinic')
  const b = await join(await cero.invite(room))
  const phone = await linkTo(t, { me: b.me, testnet })
  const row = () => phone.me.database.get('handles', room.id).then((res) => res.data)
  await waitUntil(async () => (await row())?.encryptionKey)

  await del(b.me.devices, phone.me.device.id)
  await toldOf(b.room, phone)
  await waitUntil(() => room.database.keyring.seq === 1)
  t.pass('the host rotates')
})

test('devices: a room its root closes under as it is told is left untold, with no error', async (t) => {
  const a = await ceroOpen(t)
  const room = await open(a.me.team, { name: 'clinic' })
  const phone = await linkTo(t, a)
  await seats(a.me, 2)
  // the phone's link lands whole first: its own device write, applied later, tells the room of nothing removed
  const { writerKey } = phone.me.database
  await waitUntil(
    async () => (await a.me.database.bee.system.get(writerKey))?.length === phone.me.database.length
  )
  await a.me.database.bee.updated()
  const call = room.database.call.bind(room.database)
  let calls = 0
  room.database.call = async (...args) => {
    calls++
    a.me.close()
    await waitUntil(() => room.database.closed)
    return call(...args)
  }
  const sync = a.me._sync
  const prune = sync.run.bind(sync)
  const tells = []
  sync.run = (ctx) => {
    const told = prune(ctx)
    if (ctx) tells.push(told)
    return told
  }

  await del(a.me.devices, phone.me.device.id)
  await a.me.close()
  t.is(calls, 1, 'the revoke was on its way')
  const results = await Promise.allSettled(tells)
  t.alike(
    results.map((r) => r.value),
    tells.map(() => false),
    'and each tell settles untold'
  )
})

test('devices: a device removed in the root is cut from the rooms open there as the removal resolves, and reads nothing written next', async (t) => {
  const laptop = await ceroOpen(t)
  const room = await open(laptop.me.team, { name: 'clinic' })
  const phone = await linkTo(t, laptop)
  const mine = await open(phone.me.team, { id: room.id })
  await waitUntil(() => mine.database.writable)
  await waitUntil(() => sits(room, phone))
  await put(room.messages, { text: 'pre' })
  await waitUntil(async () => (await get(mine.messages)).data.length === 1)

  await del(phone.me.devices, laptop.me.device.id)
  t.is(mine.database.keyring.seq, 1, 'the room holds its new key as the removal resolves')
  await put(mine.messages, { text: 'post' })
  const texts = (await get(mine.messages)).data.map((row) => row.text)
  t.alike(texts.sort(), ['post', 'pre'], 'the phone reads it')
  const key = mine.database.keyring.current
  t.absent(room.database.keyring.entropy(key), 'under a key the laptop does not hold')
  const { data } = await get(room.messages)
  t.alike(
    data.map((row) => row.text),
    ['pre'],
    'and the laptop reads nothing written after'
  )
})

test('devices: a room below the version that brings revoke is told nothing, and a removal there throws nothing', async (t) => {
  const team = spec.handles.team
  const { since } = team.meta
  const routes = { ...since.routes, '@cero/revoke': team.meta.version + 1 }
  const meta = { ...team.meta, since: { ...since, routes } }
  const older = { ...spec, handles: { ...spec.handles, team: { ...team, meta } } }
  const testnet = await makeTestnet(t)
  const launch = async (opts) => {
    const me = await cero(await t.tmp(), older, { bootstrap: testnet.bootstrap, ...opts })
    t.teardown(() => me.close().catch(() => {}), { order: 5 })
    return { me }
  }
  const a = await launch()
  const room = await open(a.me.team, { name: 'clinic' })
  const linking = launch({ invite: await cero.invite(a.me) })
  await cero.accept(a.me, await asked(a.me))
  const phone = await linking
  const mine = await open(phone.me.team, { id: room.id })
  await waitUntil(() => mine.database.writable)
  await waitUntil(() => sits(room, phone))

  await del(a.me.devices, phone.me.device.id)
  // no seat is deleted the old way: it stays until the type takes the removal
  t.ok(await sits(room, phone), 'its seat stays')
  t.alike(await keysOf(room.database, a.me.id), { removed: [], standing: [] }, 'with nothing told')
})

test('devices: a root update tells the rooms a device has open', async (t) => {
  const a = await ceroOpen(t)
  const b = await ceroOpen(t, { testnet: a.testnet, phrase: await cero.reveal(a.me) })
  const phone = await linkTo(t, a)
  await seats(b.me, 3)
  const room = await open(b.me.team, { name: 'lab' })
  const before = room.database.length

  await del(a.me.devices, phone.me.device.id)
  const told = await toldOf(room, phone)
  t.is(told.standing.length, 2, 'both devices that stand')
  await b.me.sync()
  t.is(room.database.length, before + 2, 'told once, by the device that has it open, and rotated')
})

test('devices: a room made after a removal holds it from its first batch, and rotates nothing when it is told', async (t) => {
  const a = await ceroOpen(t)
  const phone = await linkTo(t, a)
  await seats(a.me, 2)
  await del(a.me.devices, phone.me.device.id)
  await passed(a.me)

  const room = await open(a.me.team, { name: 'clinic' })
  const told = await keysOf(room.database, a.me.id)
  t.ok(names(told.removed, deviceKey(phone)), 'the removal is in the room')
  t.ok(names(told.standing, deviceKey(a)), 'with the device that stands')
  await a.me.sync()
  await a.me.device.tasks.flush()
  await room.database.rotation._audit()
  t.is(room.database.keyring.seq, 0, 'and no key rotated')
})

test('devices: a room made while the root still owes the rotation of a removal rotates before the app has it', async (t) => {
  const errors = []
  const a = await ceroOpen(t, { onerror: (err) => errors.push(err) })
  const phone = await linkTo(t, a)
  await seats(a.me, 2)
  a.me.database.rotation._rotate = () => Promise.reject(new Error('lost'))
  await del(a.me.devices, phone.me.device.id)
  t.absent(await a.me.database.hasRotated(), 'the root owes its rotation')

  const room = await open(a.me.team, { name: 'clinic' })
  t.ok(names((await keysOf(room.database, a.me.id)).removed, deviceKey(phone)), 'the removal is in')
  t.is(room.database.keyring.seq, 1, 'and the room writes under a key minted after it')
  t.ok(errors.length > 0, 'the failed rotation reported')
})

test('devices: a room made while the root owes the rotation of a removal has the key it writes under in the root once the root rotates, and the removed device never reads it', async (t) => {
  const a = await ceroOpen(t, { onerror: () => {} })
  const phone = await linkTo(t, a)
  await seats(a.me, 2)
  a.me.database.rotation._rotate = () => Promise.reject(new Error('lost'))
  await del(a.me.devices, phone.me.device.id)
  const room = await open(a.me.team, { name: 'clinic' })
  const key = room.database.keyring.entropy(room.database.keyring.current)
  const held = async (me) => {
    const { data } = await me.database.get('handles', room.id)
    if (!data?.epochs) return false
    return c.decode(epochEntries, data.epochs).some((e) => b4a.equals(e.entropy, key))
  }
  await waitUntil(async () => (await phone.me.database.get('handles', room.id)).data)
  const read = await waitUntil(() => held(phone.me), 2000).catch(() => false)
  t.absent(read, 'the removed device reads the room but not its key while the root owes')

  delete a.me.database.rotation._rotate
  await a.me.database.rotate()
  const stands = await waitUntil(() => held(a.me), 10000).catch(() => false)
  t.ok(stands, 'the devices that stand read it in the root')
  t.absent(await held(phone.me), 'and the removed device does not')
})

test('devices: a room only the removed device and a closed one had opened is told by a device that never opened it', async (t) => {
  const laptop = await ceroOpen(t)
  const phone = await linkTo(t, laptop)
  const lab = await open(phone.me.team, { name: 'lab' })
  await waitUntil(async () => (await laptop.me.database.get('handles', lab.id)).data?.encryptionKey)
  t.absent(
    (await laptop.me.device.storage.get('handle-keypairs', lab.id)).data,
    'the laptop never opened it'
  )

  await del(laptop.me.devices, phone.me.device.id)
  await passed(laptop.me)
  const told = await toldOf(lab, phone)
  t.ok(names(told.standing, deviceKey(laptop)), 'the room is told, by the laptop')
  await waitUntil(() => !lab.database.writable)
  t.pass('and the phone holds no seat there')
  await laptop.me.device.tasks.flush()
  t.is(laptop.me.shared._contexts.size, 0, 'the laptop left it closed')
})

test('devices: two devices of the identity that tell a room at once leave the same row', async (t) => {
  const a = await ceroOpen(t)
  const room = await open(a.me.team, { name: 'clinic' })
  const b = await ceroOpen(t, { testnet: a.testnet, phrase: await cero.reveal(a.me) })
  const mine = await open(b.me.team, { id: room.id })
  await waitUntil(() => mine.database.writable)
  const phone = await linkTo(t, a)
  await seats(a.me, 3)
  await seats(b.me, 3)

  await del(a.me.devices, phone.me.device.id)
  const rows = [await toldOf(room, phone), await toldOf(mine, phone)]
  await Promise.all([a.me.sync(), b.me.sync()])
  const lengths = [room.database.length, mine.database.length]
  t.alike(rows[0], rows[1], 'the same on both')
  t.alike(rows[0].removed, [deviceKey(phone)])
  t.ok(names(rows[0].standing, deviceKey(a)) && names(rows[0].standing, deviceKey(b)))
  await Promise.all([a.me.sync(), b.me.sync()])
  t.alike([room.database.length, mine.database.length], lengths, 'and neither tells again')
  t.alike(await keysOf(room.database, a.me.id), await keysOf(mine.database, a.me.id))
})

test('devices: two devices of the identity that tell a room at the same moment rotate it at most twice, and both read on', async (t) => {
  const a = await ceroOpen(t)
  const room = await open(a.me.team, { name: 'clinic' })
  const b = await ceroOpen(t, { testnet: a.testnet, phrase: await cero.reveal(a.me) })
  const mine = await open(b.me.team, { id: room.id })
  await waitUntil(() => mine.database.writable)
  const phone = await linkTo(t, a)
  await seats(a.me, 3)
  await seats(b.me, 3)
  // each decides to carry a rotation before the other's telling reaches it
  let arrived = 0
  let go = () => {}
  const both = new Promise((resolve) => (go = resolve))
  for (const { rotation } of [room.database, mine.database]) {
    const staying = rotation._staying.bind(rotation)
    rotation._staying = async (ops) => {
      const devices = await staying(ops)
      if (++arrived === 2) go()
      await both
      return devices
    }
  }

  await del(a.me.devices, phone.me.device.id)
  await Promise.all([toldOf(room, phone), toldOf(mine, phone)])
  const seq = () => [room.database.keyring.seq, mine.database.keyring.seq]
  await waitUntil(() => seq()[0] > 0 && seq()[0] === seq()[1])
  await put(room.messages, { text: 'laptop' })
  await put(mine.messages, { text: 'desk' })
  const texts = async (h) => (await get(h.messages)).data.map((row) => row.text).sort()
  await waitUntil(async () => (await texts(room)).length === 2 && (await texts(mine)).length === 2)
  t.alike(await texts(room), await texts(mine), 'each reads what the other writes')
  t.comment(`rotations: ${seq()}`)
  t.ok(Math.max(...seq()) <= 2, 'under one rotation each at most')
})

const MOVES = {
  asking: ['joining', 'denied', 'expired', 'cancelled'],
  joining: ['in', 'denied', 'cancelled'],
  in: ['leaving', 'removed'],
  leaving: ['left', 'removed']
}
const ENDED = ['left', 'removed', 'denied', 'expired', 'cancelled']
const STATES = [...Object.keys(MOVES), ...ENDED]

// a handles row as a join writes it, with no room behind it
const standing = (id, state, invite = 'first') => ({
  id,
  type: 'team',
  key: b4a.from(id.padEnd(32, '.').slice(0, 32)),
  state,
  invite
})

const refused = (write) =>
  write.then(
    () => false,
    (err) => err.code === 'REFUSED' || Promise.reject(err)
  )

const states = async (me) =>
  Object.fromEntries((await me.database.get('handles')).data.map((row) => [row.id, row.state]))

// past the device's own check, as a device with an older picture appends it
async function behind(me, row) {
  const { wrap } = await import('../../../../core/src/database/envelope.js')
  await me.database.bee.append(
    wrap(me.database.version, spec.dispatch.encode('@cero/add-handle', row))
  )
}

test('handles: a row changes state as its table allows and no other way, on the device and once the view is applied again', async (t) => {
  const errors = []
  const { me, dir, testnet } = await ceroOpen(t, { onerror: (err) => errors.push(err) })
  const write = (row) => me.database.set('handles', row)
  const stale = []

  for (const from of STATES) {
    for (const to of STATES) {
      const id = `${from}-${to}`
      await write(standing(id, from))
      // under the invite the row has, which lets a denied one in
      const ok = from === to || MOVES[from]?.includes(to) || `${from}-${to}` === 'denied-joining'
      t.is(await refused(write({ id, state: to })), !ok, `${from} to ${to}`)
      if (!ok) stale.push(standing(id, to))
    }
  }
  for (const end of ENDED) {
    const id = `${end}-again`
    await write(standing(id, end))
    t.ok(await refused(write({ id, state: 'asking', invite: null })), `${end} to asking, no invite`)
    t.absent(await refused(write({ id, state: 'asking', invite: 'second' })), 'and with a new one')
    await write(standing(`${end}-gone`, end))
    await me.database.del('handles', `${end}-gone`)
    t.absent((await get(me.handles, `${end}-gone`)).data, `${end} is deleted`)
  }
  await write(standing('denied-other', 'denied'))
  t.ok(
    await refused(write({ id: 'denied-other', state: 'joining', invite: 'second' })),
    'denied to joining under another invite'
  )
  stale.push({ ...standing('denied-other', 'joining'), invite: 'second' })
  t.ok(await refused(write(standing('unknown', 'paused'))), 'a state the table does not have')

  const before = await states(me)
  for (const row of stale) {
    const seen = errors.length
    await behind(me, row)
    await waitUntil(() => errors.length > seen)
  }
  t.ok(errors.every((err) => err.code === 'REFUSED'))
  await write(standing('last', 'asking'))
  t.alike(await states(me), { ...before, last: 'asking' }, 'apply refuses what the device refuses')

  await me.close()
  const meta = { ...spec.meta, rules: spec.meta.rules + 1 }
  const again = await cero(dir, { ...spec, meta }, { bootstrap: testnet.bootstrap, onerror() {} })
  t.teardown(() => again.close().catch(() => {}), { order: 5 })
  t.is((await again.database.dispatcher.built(again.database.view))[1], meta.rules, 'applied again')
  t.alike(await states(again), { ...before, last: 'asking' }, 'every row stands where it stood')
})

test('handles: an ended row is deleted through its type, and one in, leaving, asking or joining is refused', async (t) => {
  const { me } = await ceroOpen(t)
  for (const state of ['in', 'leaving', 'asking', 'joining', 'denied']) {
    await me.database.set('handles', standing(state, state))
  }
  for (const state of ['in', 'leaving', 'asking', 'joining']) {
    t.ok(await refused(del(me.team, state)), `refused while ${state}`)
  }
  await del(me.team, 'denied')
  t.absent((await get(me.team, 'denied')).data, 'gone once it is over')
})

test('handles: what is tied to an open room is undone by one close listener, and a read of its keys it closed under reports nothing', async (t) => {
  const errors = []
  const { me } = await ceroOpen(t, { onerror: (err) => errors.push(err) })
  const room = await open(me.team, { name: 'clinic' })
  t.ok(
    room.listenerCount('close') <= 1,
    'what is tied to it ends with its close, not by a listener each'
  )

  await cero.rotate(room)
  await waitUntil(async () => (await me.database.get('handles', room.id)).data.epochs?.byteLength)
  let reads = 0
  room.database.learn = async () => {
    reads++
    throw CeroError.CLOSED('Database')
  }
  await me.database.set('handles', { id: room.id, name: 'surgery' })
  await waitUntil(() => reads > 0)
  await me.database.get('handles', room.id)
  t.alike(errors, [])
})

test('handles: a row written with no state is stored in, and takes the changes in takes', async (t) => {
  const { me } = await ceroOpen(t)
  const room = await open(me.team, { name: 'clinic' })
  t.is((await me.database.get('handles', room.id)).data.state, 'in', 'a room is stored in')
  t.is((await get(me.team, room.id)).data.status, STATUS.IN, 'read by id')
  t.alike(
    (await get(me.team)).data.map((row) => row.status),
    [STATUS.IN],
    'in a list'
  )
  t.is((await get(me.handles, room.id)).data.status, STATUS.IN, 'and among every handle')
  const stream = watch(me.team, room.id)
  t.teardown(() => stream.destroy())
  const [seen] = await new Promise((resolve) => stream.once('data', (snap) => resolve([snap])))
  t.is(seen.data.status, STATUS.IN, 'and by a watch')

  t.ok(
    await refused(me.database.set('handles', { id: room.id, state: 'joining' })),
    'not to joining'
  )
  t.ok(
    await refused(me.database.set('handles', { id: room.id, state: 'left' })),
    'nor straight out'
  )
  await me.database.set('handles', { id: room.id, name: 'renamed' })
  t.is((await get(me.team, room.id)).data.status, STATUS.IN, 'another field changes and it stays')
  await me.database.set('handles', { id: room.id, state: 'leaving' })
  t.is((await get(me.team, room.id)).data.status, STATUS.LEAVING, 'in to leaving')
})

test('handles: two devices of one identity that write conflicting states end on the same row', async (t) => {
  const errors = { a: [], b: [] }
  const a = await ceroOpen(t, { onerror: (err) => errors.a.push(err.code) })
  await a.me.database.set('handles', standing('room', 'asking'))
  const b = await ceroOpen(t, {
    testnet: a.testnet,
    phrase: a.me.identity.toPhrase(),
    onerror: (err) => errors.b.push(err.code)
  })
  await waitUntil(async () => (await get(b.me.handles, 'room')).data && b.me.database.writable)

  await b.me.device.network.suspend()
  // two ends, neither of which the other may follow
  await a.me.database.set('handles', { id: 'room', state: 'expired' })
  await b.me.database.set('handles', { id: 'room', state: 'cancelled', reason: 'app' })
  await b.me.device.network.resume()

  const read = async ({ me }) => (await get(me.handles, 'room')).data
  // apart, each stands where it wrote: the same state is both logs in one order
  const row = await waitUntil(async () => {
    const [mine, theirs] = [await read(a), await read(b)]
    return mine.status === theirs.status ? mine : null
  })
  t.is(
    row.reason,
    row.status === STATUS.CANCELLED ? 'app' : null,
    'the first of the two stands, whole'
  )
  await waitUntil(() => errors.a.includes('REFUSED') && errors.b.includes('REFUSED'))
  t.pass('and both devices refused the other')
  t.is((await read(b)).status, row.status, 'for good')
})

test('handles: the rows asking, joining and leaving among 500 handles are read through the index, never a list of every handle', async (t) => {
  const { me } = await ceroOpen(t)
  const unsettled = ['asking', 'joining', 'leaving']
  await me.database.tx(async (tx) => {
    for (let i = 0; i < 500; i++) {
      const state = i % 100 === 0 ? unsettled[(i / 100) % 3] : i % 2 ? 'in' : undefined
      await tx.set('handles', standing(`room-${i}`, state))
    }
  })

  const found = []
  for (const state of unsettled) {
    found.push(...(await get(me.handles, { status: STATUS[state.toUpperCase()] })).data)
  }
  t.alike(
    found.map((row) => row.id).sort(),
    ['room-0', 'room-100', 'room-200', 'room-300', 'room-400'],
    'the five of 500'
  )

  // the same reads, counted on the view they are made against
  const paths = []
  const view = {
    find(path, range) {
      paths.push(path)
      return me.database.view.find(path, range)
    }
  }
  for (const state of unsettled) await me.database._read(view, 'handles', { state })
  t.alike(paths, Array(3).fill('@cero/handles-state'), 'one read of the index for each state')
})

// a join's ending is written by one guarded function here: driven through a join whose ask another device replaced
test('handles: a join that ends under an invite its row no longer reads leaves the row as it stands', async (t) => {
  const { me } = await ceroOpen(t)
  const random = () => Identity.randomBytes(32)
  const link = { key: random(), length: 1 }
  const invite = Invite.create({ key: random(), address: random(), link }).toString()
  const id = hid.encode(Invite.parse(invite).key)
  const { join } = Pairing
  let release = null
  const gate = new Promise((resolve) => (release = resolve))
  Pairing.join = async () => {
    await gate
    throw CeroError.DENIED('full')
  }
  t.teardown(() => void (Pairing.join = join))
  const joining = me.shared.enter('team', { invite, timeout: 0 }).catch((e) => e)
  await waitUntil(async () => (await get(me.handles, id)).data?.status === STATUS.ASKING)
  // another device of yours asks under another invite: its ask is the one the row reads now
  await me.database.set('handles', { id, state: 'asking', invite: 'second', writer: 'theirs' })
  release()
  await joining
  const { data: row } = await get(me.handles, id)
  t.alike([row.status, row.invite], [STATUS.ASKING, 'second'])
})

test('handles: a rename from a device whose copy of the row is behind on the state is not refused and does not change the state', async (t) => {
  const errors = []
  const { me } = await ceroOpen(t, { onerror: (err) => errors.push(err) })
  await me.database.set('handles', { ...standing('room', 'asking'), writer: 'first' })

  const sent = []
  const write = me.database.write
  me.database.write = (ops) => (sent.push(...ops), write.call(me.database, ops))
  await me.database.set('handles', { id: 'room', name: 'first' })
  me.database.write = write
  t.absent(sent[0][1].state, 'a rename sends no state')
  t.is(
    (await get(me.handles, 'room')).data.status,
    STATUS.ASKING,
    'and the row stands where it stood'
  )

  await me.database.set('handles', {
    id: 'room',
    state: 'denied',
    reason: 'full',
    by: 'ana',
    writer: 'second'
  })
  // the rename of a device that still reads asking
  await behind(me, { ...standing('room'), name: 'renamed', writer: 'first' })
  const row = await waitUntil(async () => {
    const { data } = await get(me.handles, 'room')
    return data.name === 'renamed' || errors.length ? data : null
  })
  t.is(row.name, 'renamed', 'the rename lands')
  t.alike(
    [row.status, row.reason, row.removedBy, row.invite, row.writer],
    [STATUS.DENIED, 'full', 'ana', 'first', 'second']
  )
  t.alike(errors, [], 'and nothing was refused')
})

test('handles: a list is the rooms the identity is in, a state named lists the others, and an id reads any', async (t) => {
  const { me } = await ceroOpen(t)
  const room = await open(me.team, { name: 'clinic' })
  for (const state of ['asking', 'left', 'denied']) {
    await me.database.set('handles', standing(state, state))
  }

  const ids = (res) => res.data.map((row) => row.id)
  t.alike(ids(await get(me.team)), [room.id], 'by type')
  t.alike(ids(await get(me.handles)), [room.id], 'among every handle')
  t.alike(ids(await get(me.team, { status: STATUS.LEFT })), ['left'], 'a state named')
  t.alike(ids(await get(me.handles, { status: STATUS.ASKING })), ['asking'], 'among every handle')
  t.is((await get(me.team, 'denied')).data.status, STATUS.DENIED, 'an id whatever its state')

  const stream = watch(me.team)
  t.teardown(() => stream.destroy())
  const seen = await new Promise((resolve) => stream.once('data', resolve))
  t.alike(ids(seen), [room.id], 'and by a watch')
})

test('handles: a page of one type among 500 with some left reads the rooms in through the index, with the exact total', async (t) => {
  const { me } = await ceroOpen(t)
  const teams = await addHandles(me, 250, 0, 'team')
  await addHandles(me, 250, 250, 'club')
  const gone = teams.filter((id, i) => i % 10 === 0)
  await me.database.tx(async (tx) => {
    for (const id of gone) {
      await tx.set('handles', { id, state: 'leaving' })
      await tx.set('handles', { id, state: 'left' })
    }
  })

  const reads = []
  const read = me.database._read
  me.database._read = function (view, name, query) {
    const find = (path, range) => (reads.push([path, range.limit]), view.find(path, range))
    return read.call(this, { find }, name, query)
  }
  const page = await get(me.team, { limit: 50, total: true })
  me.database._read = read
  t.is(page.data.length, 50, 'a page of 50')
  t.ok(
    page.data.every((row) => row.status === STATUS.IN),
    'of rooms in'
  )
  t.is(page.total, 250 - gone.length, 'the exact total')
  const active = teams.filter((id) => !gone.includes(id))
  t.alike(
    page.data.map((row) => row.id),
    active.slice(0, 50)
  )
  t.alike(
    reads,
    [['@cero/handles-type', undefined]],
    'one index read supplies both the page and count'
  )
})

test('handles: a row is deleted while in or leaving, never while asking or joining', async (t) => {
  const { me } = await ceroOpen(t)
  for (const state of ['asking', 'joining']) {
    await me.database.set('handles', standing(state, state))
    t.ok(await refused(me.database.del('handles', state)), `not while ${state}`)
    t.is((await get(me.handles, state)).data.status, STATUS[state.toUpperCase()], 'it stays')
  }
  const room = await open(me.team, { name: 'clinic' })
  await me.database.set('handles', standing('named', 'in'))
  await me.database.set('handles', standing('leaving', 'leaving'))
  for (const id of [room.id, 'named', 'leaving']) {
    await me.database.del('handles', id)
    t.absent((await get(me.handles, id)).data, 'gone')
  }
})

test('handles: a launch keeps a cancel another device asked, and deletes a denied, expired, removed or left row once it is over 2 days old', async (t) => {
  const { me, dir, testnet } = await ceroOpen(t)
  const relaunch = async (was) => {
    await was.close()
    const again = await cero(dir, spec, { bootstrap: testnet.bootstrap })
    t.teardown(() => again.close().catch(() => {}), { order: 5 })
    return again
  }
  const day = 24 * 60 * 60 * 1000
  const aged = async (store, id, days) => {
    const { data: row } = await store.get('handles', id)
    const at = Date.now() - days * day
    await store.call('add-handle', { ...row, updatedAt: at })
    t.is((await store.get('handles', id)).data.updatedAt, at, `${id} written ${days} days ago`)
  }
  await me.database.set('handles', standing('cancelled', 'cancelled'))
  await me.database.set('handles', { ...standing('denied', 'denied'), reason: 'full' })
  await me.database.set('handles', { ...standing('young', 'denied'), reason: 'full' })
  await aged(me.database, 'young', 1)
  for (const state of ['expired', 'removed', 'left']) {
    await me.database.set('handles', standing(state, state))
    await aged(me.database, state, 3)
  }

  const next = await relaunch(me)
  const read = async (id) => (await get(next.handles, id)).data
  t.is(
    (await read('cancelled'))?.status,
    STATUS.CANCELLED,
    'a cancel whose writer is on no device here stays'
  )
  for (const state of ['expired', 'removed', 'left']) {
    t.absent(await read(state), `${state} is gone`)
  }
  const denied = await read('denied')
  t.alike(
    [denied?.status, denied?.reason],
    [STATUS.DENIED, 'full'],
    'a denied row stays, with its reason'
  )
  t.is((await read('young'))?.status, STATUS.DENIED, 'a denied row a day old stays')
  await aged(next.database, 'denied', 3)

  const last = await relaunch(next)
  t.absent((await get(last.handles, 'denied')).data, 'and is gone over 2 days old')
  t.ok((await get(last.handles, 'young')).data, 'the younger one stays')
})

test('handles: a join not in after 2 days, asking or let in, is cancelled at a launch', async (t) => {
  const { me, dir, testnet } = await ceroOpen(t)
  const day = 24 * 60 * 60 * 1000
  for (const state of ['asking', 'joining']) {
    for (const days of [1, 3]) {
      const id = `${state}-${days}`
      await me.database.set('handles', standing(id, state))
      const { data: row } = await me.database.get('handles', id)
      await me.database.call('add-handle', { ...row, updatedAt: Date.now() - days * day })
    }
  }
  await me.close()
  const again = await cero(dir, spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => again.close().catch(() => {}), { order: 5 })
  for (const state of ['asking', 'joining']) {
    t.is(
      (await get(again.handles, `${state}-1`)).data.status,
      STATUS[state.toUpperCase()],
      `${state} a day stays`
    )
    t.is(
      (await get(again.handles, `${state}-3`)).data.status,
      STATUS.CANCELLED,
      `${state} 3 days ends`
    )
  }
})

test('handles: a held cancel leaves the writer and the row of a join under another invite', async (t) => {
  const { me } = await ceroOpen(t)
  const { cancel } = Pairing
  Pairing.cancel = async () => {}
  t.teardown(() => void (Pairing.cancel = cancel))
  const held = { publicKey: b4a.alloc(32, 1), secretKey: b4a.alloc(64, 1), invite: 'first' }
  const asking = { publicKey: b4a.alloc(32, 2), secretKey: b4a.alloc(64, 2), invite: 'second' }
  await me.device.storage.put('handle-keypairs', { ...asking, id: 'room' })
  await me.database.set('handles', standing('room', 'asking', 'second'))
  // the request under the first invite is taken back: its cancel is held at once
  await me.device.storage.put('asks', { ...held, id: 'held', handle: 'room', type: 'team' })
  await resume(me)
  await waitUntil(async () => !(await me.device.storage.get('asks', 'held')).data)
  const { data: kept } = await me.device.storage.get('handle-keypairs', 'room')
  t.is(kept?.invite, 'second', 'the writer of the join under the other invite stays')
  t.is((await get(me.handles, 'room')).data?.status, STATUS.ASKING, 'and so does its row')
})

test('handles: a cancel no peer took goes at a launch once it is over 2 days old, and so does a request no peer took back', async (t) => {
  const { me, dir, testnet } = await ceroOpen(t)
  const { cancel } = Pairing
  const announced = []
  Pairing.cancel = (mailbox, invite) => {
    announced.push(invite)
    return new Promise(() => {})
  }
  t.teardown(() => void (Pairing.cancel = cancel))
  const at = Date.now() - 3 * 24 * 60 * 60 * 1000
  await me.database.set('handles', standing('young', 'cancelled'))
  await me.database.set('handles', standing('old', 'cancelled'))
  const { data: row } = await me.database.get('handles', 'old')
  await me.database.call('add-handle', { ...row, updatedAt: at })
  // requests whose rows are gone: each is taken back
  const ask = (id) => ({
    id,
    handle: `asked-${id}`,
    type: 'team',
    invite: id,
    publicKey: b4a.alloc(32),
    secretKey: b4a.alloc(64)
  })
  await me.device.storage.put('asks', ask('young'))
  const { now } = Date
  Date.now = () => at
  await me.device.storage.put('asks', ask('old')).finally(() => (Date.now = now))
  await me.close()

  const again = await cero(dir, spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => again.close().catch(() => {}), { order: 5 })
  t.ok((await get(again.handles, 'young')).data, 'a cancel still owed stays')
  t.absent((await get(again.handles, 'old')).data, 'and goes over 2 days old')
  const asked = async (id) => (await again.device.storage.get('asks', id)).data
  await waitUntil(async () => !(await asked('old')))
  t.ok(await asked('young'), 'a request still announced stays')
  t.absent(announced.includes('old'), 'and one over 2 days old goes unannounced')
})

test('handles: a request taken back is announced once, however often the rows move', async (t) => {
  const { me } = await ceroOpen(t)
  const { cancel } = Pairing
  let announced = 0
  Pairing.cancel = () => {
    announced++
    return new Promise(() => {})
  }
  t.teardown(() => void (Pairing.cancel = cancel))
  const writer = { publicKey: b4a.alloc(32), secretKey: b4a.alloc(64) }
  await me.device.storage.put('asks', {
    ...writer,
    id: 'gone',
    handle: 'gone',
    type: 'team',
    invite: 'first'
  })
  await Promise.all([resume(me), resume(me), resume(me)])
  t.is(announced, 1)
})

test('Handle: a page of one type reads through its index the rows, in the order, that filtering every handle gives', async (t) => {
  const { me } = await ceroOpen(t)
  for (const [type, count] of Object.entries({ team: 7, club: 5, room: 6 })) {
    await addHandles(me, count, 0, type)
  }
  await addHandles(me, 4, 7, 'team')
  await me.database.set('handles', {
    id: (await me.database.get('handles')).data[0].id,
    name: 'renamed'
  })
  const every = (await me.database.get('handles')).data
  const filtered = every.filter((row) => row.type === 'team').sort((a, b) => a.index - b.index)
  const ids = (rows) => rows.map((row) => row.id)

  const reads = []
  const read = me.database.get.bind(me.database)
  me.database.get = (name, query) => {
    if (name === 'handles') reads.push(query)
    return read(name, query)
  }
  t.alike(ids((await get(me.team)).data), ids(filtered), 'the whole list')
  t.alike(ids((await get(me.team, { limit: 4 })).data), ids(filtered.slice(0, 4)), 'a page')
  const back = await get(me.team, { limit: 4, reverse: true, total: true })
  t.alike(ids(back.data), ids(filtered.slice(-4).reverse()), 'a page from the end')
  t.is(back.total, filtered.length, 'and the count of the type')
  const after = filtered[2].id
  const past = filtered.filter((row) => row.id > after)
  t.alike(ids((await get(me.team, { gt: after })).data), ids(past), 'a range of ids')

  const stream = watch(me.team, { limit: 3, reverse: true })
  t.teardown(() => stream.destroy())
  const [first] = await new Promise((resolve) => stream.once('data', (res) => resolve([res])))
  t.alike(ids(first.data), ids(filtered.slice(-3).reverse()), 'a watch of the type')
  t.ok(
    reads.every((query) => query.type === 'team'),
    'each read asks the store for the type'
  )
})

const builds = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', '.build-typed')
process.on('exit', () => rmSync(builds, { recursive: true, force: true }))

test('Handle: a store written before the index of the handles by type lists its rooms by type', async (t) => {
  const sch = {
    room: { notes: T.collection({ text: T.string }) },
    club: { notes: T.collection({ text: T.string }) }
  }
  // the spec as a release with no such index built it
  const shipped = async (dir) => {
    rmSync(dir, { recursive: true, force: true })
    const { indexes } = DEFS.main.handles
    delete DEFS.main.handles.indexes
    try {
      await build(dir, sch, { extensions: [] })
    } finally {
      DEFS.main.handles.indexes = indexes
    }
  }
  const load = async (dir) => (await import(pathToFileURL(join(dir, 'index.js')).href)).spec
  await shipped(join(builds, 'before'))
  const before = await load(join(builds, 'before'))

  const testnet = await makeTestnet(t)
  const store = await t.tmp()
  const opts = { bootstrap: testnet.bootstrap, extensions: [] }
  const first = await cero(store, before, opts)
  for (const n of [1, 2, 3]) {
    await open(first.room, { name: `room ${n}` })
    await open(first.club, { name: `club ${n}` })
  }
  await first.close()

  // the app's next build, over the spec it shipped
  await shipped(join(builds, 'now'))
  await build(join(builds, 'now'), sch, { extensions: [] })
  const now = await load(join(builds, 'now'))
  t.not(now.database.versions.db, before.database.versions.db, 'the index changes the database')
  const me = await cero(store, now, opts)
  t.teardown(() => me.close().catch(() => {}), { order: 5 })
  const page = await get(me.room, { limit: 2, reverse: true, total: true })
  t.alike(
    page.data.map((row) => row.name),
    ['room 3', 'room 2'],
    'the rooms written before it'
  )
  t.is(page.total, 3)
  t.alike(
    (await get(me.club)).data.map((row) => row.name),
    ['club 1', 'club 2', 'club 3']
  )
})

test('handles: a join denied after its keys arrived keeps no key on its row and no topics row, and a push about it is not verified', async (t) => {
  const { me: owner, testnet } = await ceroOpen(t)
  const room = await open(owner.team, { name: 'clinic' })
  await put(room.messages, { text: 'hi' })
  const { me } = await ceroOpen(t, { testnet })
  const topic = b4a.toHex(room.database.discoveryKey)
  const invite = await cero.invite(room)
  const withdraw = async () => {
    await waitUntil(async () => (await me.device.storage.get('topics', topic)).data)
    const promised = await waitUntil(
      async () => (await get(room.requests)).data.find((r) => r.promised) || null
    )
    await decline(room, promised, { reason: 'not you' })
  }
  const err = await refusedAtClaim(t, me, me.team, invite, withdraw)
  t.is(err.code, 'DENIED')
  const { data: row } = await get(me.team, room.id)
  t.is(row.status, STATUS.DENIED)
  t.absent(row.encryptionKey, 'no key on its row')
  t.absent(row.epochs, 'nor its epochs')
  await me.topics.store.follow()
  t.absent((await me.device.storage.get('topics', topic)).data, 'no topics row')
  const payload = encode(
    await createNotification(room.database.bee.local, {
      roomKey: room.database.key,
      extra: b4a.from('messages')
    })
  )
  t.is(await verify(me, payload), null, 'a push about it is not verified')
})

test('handles: a topics row is kept for a handle in or joining, and dropped once it leaves', async (t) => {
  const { me } = await ceroOpen(t)
  const room = await open(me.team, { name: 'clinic' })
  const topic = b4a.toHex(room.database.discoveryKey)
  await waitUntil(async () => (await me.device.storage.get('topics', topic)).data)
  await me.database.set('handles', { id: room.id, state: 'leaving' })
  await waitUntil(async () => !(await me.device.storage.get('topics', topic)).data)
  t.ok((await get(me.team, room.id)).data.encryptionKey, 'its row still has the key')
})

// one identity on two devices, both seated in a host's room
async function seatedTwins(t) {
  const testnet = await makeTestnet(t)
  const host = await openHandle(t, { testnet })
  const room = await open(host.me.team, { name: 'clinic' })
  const invite = await cero.invite(room)
  const a = await openHandle(t, { testnet })
  const b = await openHandle(t, { testnet, identity: a.identity, key: a.me.database.key })
  await b.me.database.bootstrap({ recovering: true })
  const onA = await open(a.me.team, { invite })
  await waitUntil(async () => (await get(b.me.team, room.id)).data?.encryptionKey)
  const onB = await open(b.me.team, { id: room.id })
  t.teardown(() => onB.close().catch(() => {}))
  const states = (me) => {
    const seen = []
    const off = me.database.onUpdate('handles', async () => {
      const state = (await get(me.team, room.id)).data?.status
      if (state && seen.at(-1) !== state) seen.push(state)
    })
    t.teardown(off)
    return seen
  }
  return { host, room, a, b, onA, onB, states }
}

test('leave: the row reads leaving, then is gone on every device of the identity once the room holds the removal', async (t) => {
  const { room, a, b, onA, states } = await seatedTwins(t)
  const seen = [states(a.me), states(b.me)]
  await cero.leave(onA)
  for (const me of [a.me, b.me]) {
    await waitUntil(async () => !(await get(me.team, room.id)).data)
  }
  // an update that lands before the leaving reads the row as it stood
  for (const s of seen) {
    t.alike(s.slice(s[0] === STATUS.IN ? 1 : 0), [STATUS.LEAVING], 'leaving, then gone')
  }
  t.is(await statusIn(room.database, a.identity.id), 'left', 'the room holds her leaving')
})

test('leave: alone in the room, with nobody to hold the leaving, the row goes', async (t) => {
  const { me } = await ceroOpen(t)
  const room = await open(me.team, { name: 'notes' })
  await cero.leave(room)
  await waitUntil(async () => !(await get(me.team, room.id)).data)
  t.pass('gone with no other device and no mirror')
})

test('leave: with someone else in the room, the row waits for a device to hold the leaving', async (t) => {
  const { me: host, testnet } = await ceroOpen(t)
  const room = await open(host.team, { name: 'clinic' })
  const { me } = await ceroOpen(t, { testnet })
  const joined = await open(me.team, { invite: await cero.invite(room) })
  await waitUntil(async () => (await get(room.members, me.identity.id)).data)
  await host.close()
  const held = joined.database.waitHeld.bind(joined.database)
  const waiting = new Promise((resolve) => {
    joined.database.waitHeld = (opts) => {
      if (!opts?.applied) resolve()
      return held(opts)
    }
  })
  await cero.leave(joined)
  await waiting
  t.is(
    (await get(me.team, room.id)).data.status,
    STATUS.LEAVING,
    'leaving, with nobody there to hold it'
  )
})

test('leave: someone accepted who has yet to take her seat may still hold the leaving, so the row waits', async (t) => {
  const { me, testnet } = await ceroOpen(t)
  const room = await open(me.team, { name: 'gated' })
  const peer = await ceroOpen(t, { testnet })
  open(peer.me.team, { invite: await cero.invite(room, { confirm: true }) }).catch(() => {})
  const request = await nextRequest(room)
  await peer.me.close()
  await accept(room, request)
  const held = room.database.waitHeld.bind(room.database)
  const waiting = new Promise((resolve) => {
    room.database.waitHeld = (opts) => {
      if (!opts?.applied) resolve()
      return held(opts)
    }
  })
  await cero.leave(room)
  await waiting
  t.is((await get(me.team, room.id)).data.status, STATUS.LEAVING, 'leaving, until she comes')
})

test('leave: a leaving nobody held is given up at a launch once it is over 2 days old', async (t) => {
  const { me: host, testnet } = await ceroOpen(t)
  const { me, dir } = await ceroOpen(t, { testnet })
  const day = 24 * 60 * 60 * 1000
  const rooms = []
  for (const days of [1, 3]) {
    const room = await open(host.team, { name: `clinic ${days}` })
    const joined = await open(me.team, { invite: await cero.invite(room) })
    await waitUntil(async () => (await get(room.members, me.identity.id)).data)
    rooms.push({ id: room.id, joined, days })
  }
  await host.close()
  for (const { id, joined, days } of rooms) {
    await cero.leave(joined)
    const { data: row } = await me.database.get('handles', id)
    t.is(row.state, 'leaving')
    await me.database.call('add-handle', { ...row, updatedAt: Date.now() - days * day })
  }
  const [young, old] = rooms
  // no _carryOn to call: a leave is a task, carried on by the launch, which gives the old one up
  await me.close()
  const again = await cero(dir, spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => again.close().catch(() => {}), { order: 5 })
  await waitUntil(async () => !(await get(again.team, old.id)).data)
  t.pass('one 3 days old is gone')
  t.is((await get(again.team, young.id)).data?.status, STATUS.LEAVING, 'one a day old still waits')
  t.absent((await again.device.storage.get('handle-keypairs', old.id)).data, 'with its writer')
  t.ok(
    (await again.device.storage.get('handle-keypairs', young.id)).data,
    'the younger keeps its own'
  )
})

test('leave: a row the app deletes while its removal is being read is not written again', async (t) => {
  const { room, a, onA } = await seatedTwins(t)
  const getMember = onA.database.getMember.bind(onA.database)
  onA.database.getMember = async (id) => {
    await a.me.database.del('handles', room.id)
    const member = await getMember(id)
    return { ...member, id, status: 'removed', by: member?.by ?? null }
  }
  await a.me.shared.markRemoved(onA)
  t.absent((await get(a.me.team, room.id)).data, 'deleted, and it stays deleted')
})

test('leave: an app closed while leaving goes on at the next launch', async (t) => {
  const { me: host, testnet } = await ceroOpen(t)
  const room = await open(host.team, { name: 'clinic' })
  const { me, dir } = await ceroOpen(t, { testnet })
  const joined = await open(me.team, { invite: await cero.invite(room) })
  await waitUntil(async () => (await get(room.members, me.identity.id)).data)
  // the rest of the leave is held: nobody holds her removal while this app runs
  joined.database.waitHeld = () => new Promise(() => {})
  await cero.leave(joined)
  t.is((await get(me.team, room.id)).data.status, STATUS.LEAVING)
  await me.close()
  const again = await cero(dir, spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => again.close().catch(() => {}), { order: 5 })
  await waitUntil(async () => !(await get(again.team, room.id)).data)
  t.is(await statusIn(room.database, me.identity.id), 'left', 'the launch carried it out')
})

test('removed: a removal by an admin reads removed with her id in by, and the row keeps no key', async (t) => {
  const { host, room, a, b } = await seatedTwins(t)
  await del(room.members, a.identity.id)
  for (const me of [a.me, b.me]) {
    const row = await waitUntil(async () => {
      const { data } = await get(me.team, room.id)
      return data?.status === STATUS.REMOVED ? data : null
    })
    t.is(row.removedBy, host.identity.id, 'by the admin')
    t.absent(row.encryptionKey, 'no key')
  }
})

test('removed: a device removed from a room opens it with a new invite: the open is refused, and its identity stays in', async (t) => {
  const { room, a, b, onA, onB, states } = await seatedTwins(t)
  const seen = states(a.me)
  const seat = hid.encode(onB.database.writerKey)
  // the open resolves on its own view of its seat: the host takes it out once it holds it
  await waitUntil(async () => (await room.database.get('devices', seat)).data)
  await del(room.devices, seat)
  // its row, not the flag: the flag drops as the removal applies, before the view the open reads holds it
  await waitUntil(async () => !(await onB.database.get('devices', seat)).data || null)

  const err = await open(b.me.team, { invite: await cero.invite(room) }).catch((e) => e)
  t.is(err?.code, 'DENIED', 'the open is refused')
  t.is(err?.reason, 'removed')
  t.is(
    (await get(a.me.team, room.id)).data.status,
    STATUS.IN,
    'the row stays in on her other device'
  )
  t.ok(
    seen.every((state) => state === STATUS.IN),
    'and never moved'
  )
  await put(onA.messages, { text: 'still here' })
  await waitUntil(async () => (await get(room.messages)).data.some((m) => m.text === 'still here'))
  t.pass('her other device still writes in the room')
  const wrong = await a.me.shared.enter('ward', { invite: await cero.invite(room) }).catch((e) => e)
  t.is(wrong?.code, 'UNKNOWN', 'an open as a type the spec lacks is refused')
  t.is((await get(a.me.team, room.id)).data.status, STATUS.IN, 'and writes no state')
})

test('leave: a room left is joined again with a new invite, and a row at removed is deleted by the app', async (t) => {
  const { room, a, onA } = await seatedTwins(t)
  await waitUntil(async () => (await get(room.members, a.identity.id)).data)
  await cero.leave(onA)
  await waitUntil(async () => !(await get(a.me.team, room.id)).data)
  // a code minted after she left, as the room holds it, brings her back
  await waitUntil(async () => !(await get(room.members, a.identity.id)).data)
  const back = await open(a.me.team, { invite: await cero.invite(room) })
  t.teardown(() => back.close().catch(() => {}))
  t.is((await get(a.me.team, room.id)).data.status, STATUS.IN, 'in again')
  await waitUntil(async () => (await get(room.members, a.identity.id)).data)
  await del(room.members, a.identity.id)
  await waitUntil(async () => (await get(a.me.team, room.id)).data?.status === STATUS.REMOVED)
  await a.me.database.del('handles', room.id)
  t.absent((await get(a.me.team, room.id)).data, 'deleted')
})

test('status: owed is true while this device waits for the keys it asked for, and false once it holds them', async (t) => {
  const { host, room, join } = await hosted(t, 'keys')
  const joined = await join(await cero.invite(room))
  t.is((await get(joined.room.status)).data.owed, false)
  const seen = []
  cero.watch(joined.room.status).on('data', ({ data }) => seen.push(data.owed))

  // the next key sealed to the host's device alone, and a write under it
  const { data: devices } = await room.database.get('devices')
  const own = devices.filter((d) => d.memberId === host.identity.id)
  await room.database.rotation._rotate(false, own)
  await put(room.messages, { text: 'under' })
  await waitUntil(async () => seen.includes(true) || null)
  t.pass('owed once it asked')
  await waitUntil(async () => (await get(joined.room.messages)).data.length === 1 || null)
  await waitUntil(async () => (await get(joined.room.status)).data.owed === false || null)
  t.pass('and not once it was sent them, and reads what was written under them')
})

test('devices: a room where the identity only reads is told by a device of hers with no row there, the removed device loses its row, and one who may remove rotates', async (t) => {
  const a = await ceroOpen(t)
  const room = await open(a.me.team, { name: 'clinic' })
  await put(room.messages, { text: 'pre' })
  const errors = []
  const b = await ceroOpen(t, { testnet: a.testnet })
  const phone = await linkTo(t, b, { onerror: (err) => errors.push(err) })
  const seen = await open(b.me.team, { invite: await cero.invite(room, { role: 'reader' }) })
  await waitUntil(() => sits(room, b))
  const theirs = await open(phone.me.team, { id: seen.id })
  await waitUntil(async () => (await get(theirs.messages)).data.length === 1)
  t.absent(await sits(room, phone), 'her other device holds no row there')

  await del(phone.me.devices, b.me.device.id)
  const told = await waitUntil(async () => {
    const told = await keysOf(room.database, b.me.id)
    return names(told.removed, deviceKey(b)) ? told : null
  })
  t.alike(told.standing, [deviceKey(phone)], 'told the key that stands')
  await waitUntil(async () => !(await sits(room, b)))
  t.pass('the removed device has no row there')
  await waitUntil(() => room.database.keyring.seq === 1)
  t.pass('and the host rotates')
  t.alike(errors, [], 'with no error')
})

test('devices: a room where the identity only reads is told by the device of hers that sat there', async (t) => {
  const a = await ceroOpen(t)
  const room = await open(a.me.team, { name: 'clinic' })
  const b = await ceroOpen(t, { testnet: a.testnet })
  const seen = await open(b.me.team, { invite: await cero.invite(room, { role: 'reader' }) })
  const phone = await linkTo(t, b)
  await seats(b.me, 2)

  await del(b.me.devices, phone.me.device.id)
  await b.me.sync()
  t.absent(seen.database.writable, 'a reader has no seat')
  const told = await waitUntil(async () => {
    const told = await keysOf(room.database, b.me.id)
    return names(told.removed, deviceKey(phone)) ? told : null
  })
  t.alike(told.standing, [deviceKey(b)], 'told the key that stands')
  await waitUntil(() => room.database.keyring.seq === 1)
  t.pass('the removed device held the key through the root: the host rotates')
})

test('devices: a room the identity reads only from the removed device is told by a device of hers that never opened it, and the host rotates', async (t) => {
  const host = await ceroOpen(t)
  const news = await open(host.me.team, { name: 'news' })
  const laptop = await ceroOpen(t, { testnet: host.testnet })
  const phone = await linkTo(t, laptop)
  await seats(laptop.me, 2)
  await laptop.me.close()
  const seen = await open(phone.me.team, { invite: await cero.invite(news, { role: 'reader' }) })
  await waitUntil(() => sits(news, phone))
  const me = await relaunch(t, laptop)
  const row = () => get(me.handles, seen.id).then((res) => res.data)
  await waitUntil(async () => (await row())?.status === STATUS.IN)
  t.absent(
    (await me.device.storage.get('handle-keypairs', seen.id)).data,
    'the laptop never opened it'
  )

  await del(me.devices, phone.me.device.id)
  const told = await waitUntil(async () => {
    const told = await keysOf(news.database, me.id)
    return names(told.removed, deviceKey(phone)) ? told : null
  })
  t.alike(told.standing, [deviceKey(laptop)], 'told by the laptop')
  await waitUntil(async () => !(await sits(news, phone)))
  t.pass('the phone has no row there')
  await waitUntil(() => news.database.keyring.seq === 1)
  t.pass('and the host rotates')
})

test('devices: a room the identity only reads, told by a pass as its host drops off, is told once the host is back', async (t) => {
  const host = await ceroOpen(t)
  const news = await open(host.me.team, { name: 'news' })
  const laptop = await ceroOpen(t, { testnet: host.testnet })
  const phone = await linkTo(t, laptop)
  await seats(laptop.me, 2)
  await laptop.me.close()
  const seen = await open(phone.me.team, { invite: await cero.invite(news, { role: 'reader' }) })
  await waitUntil(() => sits(news, phone))
  const me = await relaunch(t, laptop)
  await waitUntil(async () => (await me.database.get('handles', seen.id)).data?.state === 'in')

  const { call } = Database.prototype
  let suspended = false
  Database.prototype.call = async function (op, data) {
    const theirs = this === news.database || this === seen.database
    if (op === 'revoke' && !theirs && !suspended && b4a.equals(this.key, news.database.key)) {
      suspended = true
      await host.me.device.network.suspend()
      await phone.me.device.network.suspend()
    }
    return call.call(this, op, data)
  }
  t.teardown(() => (Database.prototype.call = call))
  await del(me.devices, phone.me.device.id)
  await waitUntil(() => suspended)
  await me.device.tasks.flush()
  Database.prototype.call = call
  // a pass counts a room told by its mark
  const { told: removed } = await lists(me)
  const { data: before } = await me.device.storage.get('handle-keypairs', seen.id)
  t.absent(before?.told && b4a.equals(before.told, removed), 'no pass counts it told yet')
  await host.me.device.network.resume()
  await phone.me.device.network.resume()

  const told = await waitUntil(async () => {
    const told = await keysOf(news.database, me.id)
    return names(told.removed, deviceKey(phone))
  }, 20000).catch(() => false)
  t.ok(told, 'the host hears the removal')
  await passed(me)
  t.pass('and a pass counts it told')
  await waitUntil(() => news.database.keyring.seq === 1)
  t.pass('the host rotates')
  await put(news.messages, { text: 'after' })
  const read = await waitUntil(async () => (await get(seen.messages)).data.length === 1, 10000)
    .then(() => true)
    .catch(() => false)
  t.absent(read, 'and the removed device reads nothing written next')
})

test('devices: a room the identity only reads, told by a pass that only the removed device hears, is told once the host is back', async (t) => {
  const host = await ceroOpen(t)
  const news = await open(host.me.team, { name: 'news' })
  const laptop = await ceroOpen(t, { testnet: host.testnet })
  const phone = await linkTo(t, laptop)
  await seats(laptop.me, 2)
  await laptop.me.close()
  const seen = await open(phone.me.team, { invite: await cero.invite(news, { role: 'reader' }) })
  await waitUntil(() => sits(news, phone))
  const me = await relaunch(t, laptop)
  await waitUntil(async () => (await me.database.get('handles', seen.id)).data?.state === 'in')

  const { call } = Database.prototype
  let suspended = false
  Database.prototype.call = async function (op, data) {
    const theirs = this === news.database || this === seen.database
    if (op === 'revoke' && !theirs && !suspended && b4a.equals(this.key, news.database.key)) {
      suspended = true
      await host.me.device.network.suspend()
    }
    return call.call(this, op, data)
  }
  t.teardown(() => (Database.prototype.call = call))
  await del(me.devices, phone.me.device.id)
  await waitUntil(() => suspended)
  await me.device.tasks.flush()
  Database.prototype.call = call
  // the removed device, the one peer that held the telling, goes away with it
  await phone.me.device.network.suspend()
  await host.me.device.network.resume()

  const told = await waitUntil(async () => {
    const told = await keysOf(news.database, me.id)
    return names(told.removed, deviceKey(phone))
  }, 20000).catch(() => false)
  t.ok(told, 'the host hears the removal')
  await passed(me)
  t.pass('and a pass counts it told')
  await waitUntil(() => news.database.keyring.seq === 1)
  t.pass('the host rotates')
})

test('devices: a room the identity only reads, open as its host and the removed device drop off, is told once the host is back after the app quits', async (t) => {
  const host = await ceroOpen(t)
  const news = await open(host.me.team, { name: 'news' })
  const laptop = await ceroOpen(t, { testnet: host.testnet })
  const phone = await linkTo(t, laptop)
  await seats(laptop.me, 2)
  await laptop.me.close()
  const seen = await open(phone.me.team, { invite: await cero.invite(news, { role: 'reader' }) })
  await waitUntil(() => sits(news, phone))
  const me = await relaunch(t, laptop)
  await waitUntil(async () => (await me.database.get('handles', seen.id)).data?.state === 'in')
  await open(me.team, { id: seen.id })

  const { call } = Database.prototype
  let suspended = false
  Database.prototype.call = async function (op, data) {
    const theirs = this === news.database || this === seen.database
    if (op === 'revoke' && !theirs && !suspended && b4a.equals(this.key, news.database.key)) {
      suspended = true
      await host.me.device.network.suspend()
      await phone.me.device.network.suspend()
    }
    return call.call(this, op, data)
  }
  t.teardown(() => (Database.prototype.call = call))
  await del(me.devices, phone.me.device.id)
  await waitUntil(() => suspended)
  await me.device.tasks.flush()
  Database.prototype.call = call
  // a pass counts a room told by its mark
  const { told: removed } = await lists(me)
  const { data: before } = await me.device.storage.get('handle-keypairs', seen.id)
  t.absent(before?.told && b4a.equals(before.told, removed), 'no pass counts it told yet')
  await me.close()
  const again = await relaunch(t, laptop)
  await host.me.device.network.resume()
  await phone.me.device.network.resume()

  const told = await waitUntil(async () => {
    const told = await keysOf(news.database, again.id)
    return names(told.removed, deviceKey(phone))
  }, 20000).catch(() => false)
  t.ok(told, 'the host hears the removal')
})

test('devices: a room whose view shows no device yet is not taken for one only the identity writes in', async (t) => {
  const host = await ceroOpen(t)
  const news = await open(host.me.team, { name: 'news' })
  const laptop = await ceroOpen(t, { testnet: host.testnet })
  const phone = await linkTo(t, laptop)
  await seats(laptop.me, 2)
  await laptop.me.close()
  const seen = await open(phone.me.team, { invite: await cero.invite(news, { role: 'reader' }) })
  await waitUntil(() => sits(news, phone))
  const me = await relaunch(t, laptop)
  await waitUntil(async () => (await me.database.get('handles', seen.id)).data?.state === 'in')

  const { call, get } = Database.prototype
  const mine = (db) =>
    db !== news.database && db !== seen.database && b4a.equals(db.key, news.database.key)
  let suspended = false
  Database.prototype.call = async function (op, data) {
    if (op === 'revoke' && mine(this) && !suspended) {
      suspended = true
      await host.me.device.network.suspend()
      await phone.me.device.network.suspend()
    }
    return call.call(this, op, data)
  }
  Database.prototype.get = async function (name, query) {
    if (name === 'devices' && query === undefined && suspended && mine(this)) return { data: [] }
    return get.call(this, name, query)
  }
  t.teardown(() => {
    Database.prototype.call = call
    Database.prototype.get = get
  })
  await del(me.devices, phone.me.device.id)
  await waitUntil(() => suspended)
  await me.device.tasks.flush()
  // a pass counts a room told by its mark
  const { told: removed } = await lists(me)
  const { data: told } = await me.device.storage.get('handle-keypairs', seen.id)
  t.absent(told?.told && b4a.equals(told.told, removed), 'no pass counts it told')
})

test('devices: a room no peer holds the telling of stays untold, and the next pass tells it', async (t) => {
  const host = await ceroOpen(t)
  const news = await open(host.me.team, { name: 'news' })
  const laptop = await ceroOpen(t, { testnet: host.testnet })
  const phone = await linkTo(t, laptop)
  await seats(laptop.me, 2)
  await laptop.me.close()
  const seen = await open(phone.me.team, { invite: await cero.invite(news, { role: 'reader' }) })
  await waitUntil(() => sits(news, phone))
  const me = await relaunch(t, laptop)
  await waitUntil(async () => (await me.database.get('handles', seen.id)).data?.state === 'in')

  const { waitHeld } = Database.prototype
  let tries = 0
  Database.prototype.waitHeld = async function (opts) {
    const theirs = this === news.database || this === seen.database
    if (!opts?.applied || theirs || !b4a.equals(this.key, news.database.key)) {
      return waitHeld.call(this, opts)
    }
    tries++
    throw new Error('nobody holds it')
  }
  t.teardown(() => (Database.prototype.waitHeld = waitHeld))
  await del(me.devices, phone.me.device.id)
  await waitUntil(() => tries >= 1)
  await me.device.tasks.flush()
  // no second try on a turn: the context stays open until a peer holds it, and the next pass looks again
  t.is(tries, 1, 'tried by the pass')
  const { data: row } = await me.device.storage.get('handle-keypairs', seen.id)
  t.absent(row.told, 'the room is not marked told')
  // a pass counts a room told by its mark
  const { told: removed } = await lists(me)
  const { data: told } = await me.device.storage.get('handle-keypairs', seen.id)
  t.absent(told?.told && b4a.equals(told.told, removed), 'nor does the pass count it')

  Database.prototype.waitHeld = waitHeld
  await me.sync()
  await passed(me)
  t.pass('the next pass tells it')
})

test('devices: a device whose row in a room keeps no key tells it with a proof', async (t) => {
  const a = await ceroOpen(t)
  const room = await open(a.me.team, { name: 'clinic' })
  const phone = await linkTo(t, a)
  await seats(a.me, 2)
  const own = hid.encode(room.database.writerKey)
  const read = room.database.get.bind(room.database)
  room.database.get = async (name, query) => {
    const res = await read(name, query)
    if (name !== 'devices' || query !== own || !res.data) return res
    return { ...res, data: { ...res.data, key: null } }
  }
  const sent = []
  const call = room.database.call.bind(room.database)
  room.database.call = (op, data) => {
    if (op === 'revoke') sent.push(data)
    return call(op, data)
  }

  await del(a.me.devices, phone.me.device.id)
  await toldOf(room, phone)
  t.is(sent.length, 1)
  t.ok(sent[0].proof, 'its identity signs over its core')
})

test('devices: a room below the version that brings revoke, where the identity only reads, is told nothing and hears no error, and is told at its open once its version brings it', async (t) => {
  const team = spec.handles.team
  const { since } = team.meta
  const routes = { ...since.routes, '@cero/revoke': team.meta.version + 1 }
  const meta = { ...team.meta, since: { ...since, routes } }
  const older = { ...spec, handles: { ...spec.handles, team: { ...team, meta } } }
  const testnet = await makeTestnet(t)
  const errors = []
  const launch = async (opts) => {
    const onerror = (err) => errors.push(err)
    const dir = await t.tmp()
    const me = await cero(dir, older, { bootstrap: testnet.bootstrap, onerror, ...opts })
    t.teardown(() => me.close().catch(() => {}), { order: 5 })
    return { me, dir }
  }
  const a = await launch()
  const room = await open(a.me.team, { name: 'clinic' })
  const b = await launch()
  const linking = launch({ invite: await cero.invite(b.me) })
  await cero.accept(b.me, await asked(b.me))
  const phone = await linking
  const seen = await open(b.me.team, { invite: await cero.invite(room, { role: 'reader' }) })
  await waitUntil(() => sits(room, b))
  const theirs = await open(phone.me.team, { id: seen.id })
  await waitUntil(() => theirs.database.opened)

  await del(phone.me.devices, b.me.device.id)
  await phone.me.sync()
  await phone.me.device.tasks.flush()
  t.alike(errors, [], 'a reader there has nothing to tell it by')
  t.alike(await keysOf(room.database, b.me.id), { removed: [], standing: [] }, 'and tells nothing')

  await phone.me.close()
  // told at its next open, not by the launch: a build that brings the route starts no pass of its own
  const later = await tally(async () => {
    const again = await cero(phone.dir, spec, { bootstrap: testnet.bootstrap })
    t.teardown(() => again.close().catch(() => {}), { order: 1 })
    await open(again.team, { id: seen.id })
  })
  t.is(later.tellings, 1, 'at the version that brings it, its open tells it')
})

test('devices: a room that stays below the version that brings revoke is not opened again at every launch', async (t) => {
  const team = spec.handles.team
  const { since } = team.meta
  const routes = { ...since.routes, '@cero/revoke': team.meta.version + 1 }
  const meta = { ...team.meta, since: { ...since, routes } }
  const older = { ...spec, handles: { ...spec.handles, team: { ...team, meta } } }
  const testnet = await makeTestnet(t)
  const launch = async (opts) => {
    const dir = await t.tmp()
    const me = await cero(dir, older, { bootstrap: testnet.bootstrap, ...opts })
    t.teardown(() => me.close().catch(() => {}), { order: 5 })
    return { me, dir }
  }
  const a = await launch()
  const room = await open(a.me.team, { name: 'clinic' })
  const b = await launch()
  const linking = launch({ invite: await cero.invite(b.me) })
  await cero.accept(b.me, await asked(b.me))
  const phone = await linking
  const seen = await open(b.me.team, { invite: await cero.invite(room, { role: 'reader' }) })
  await waitUntil(() => sits(room, b))
  const theirs = await open(phone.me.team, { id: seen.id })
  await waitUntil(() => theirs.database.opened)
  await del(phone.me.devices, b.me.device.id)
  await phone.me.sync()
  await phone.me.device.tasks.flush()
  await phone.me.close()

  const relaunch = () =>
    tally(async () => {
      const again = await cero(phone.dir, older, { bootstrap: testnet.bootstrap })
      await again.device.tasks.flush()
      await again.close()
    })
  await relaunch()
  const later = await relaunch()
  t.is(later.opened, 0, 'nothing changed since the last launch: no room is opened')

  const forgot = await cero(phone.dir, older, { bootstrap: testnet.bootstrap })
  await forgot.device.tasks.flush()
  await forgot.device.storage.set('told', { stamp: null })
  await forgot.close()
  const pass = await relaunch()
  t.is(pass.opened, 0, 'a pass that runs again opens no room it found below')
})

test('devices: a room told what the root holds is not written to again at the next open', async (t) => {
  const a = await ceroOpen(t)
  const room = await open(a.me.team, { name: 'clinic' })
  const phone = await linkTo(t, a)
  await seats(a.me, 2)
  await del(a.me.devices, phone.me.device.id)
  await toldOf(room, phone)
  await a.me.sync()

  const { id } = room
  await a.me.close()
  const again = await cero(a.dir, spec, { bootstrap: a.testnet.bootstrap })
  t.teardown(() => again.close().catch(() => {}), { order: 1 })
  const { call } = Database.prototype
  let tellings = 0
  Database.prototype.call = function (op, data) {
    if (op === 'revoke') tellings++
    return call.call(this, op, data)
  }
  try {
    await open(again.team, { id })
    await again.sync()
  } finally {
    Database.prototype.call = call
  }
  t.is(tellings, 0, 'the compare finds it told')
})

test('devices: a device its own root does not seat tells no room', async (t) => {
  const a = await ceroOpen(t)
  const room = await open(a.me.team, { name: 'clinic' })
  const phone = await linkTo(t, a)
  const mine = await open(phone.me.team, { id: room.id })
  await waitUntil(() => mine.database.writable)
  await waitUntil(() => sits(room, phone))

  // its root as a removal of it reaches the device before the rooms were told
  const root = phone.me.database
  const read = root.get.bind(root)
  const out = (row) => row.key && b4a.equals(row.key, deviceKey(phone))
  root.removals = async () => [deviceKey(phone)]
  root.get = async (name, query) => {
    const res = await read(name, query)
    return name === 'devices' ? { ...res, data: res.data.filter((row) => !out(row)) } : res
  }
  await mine.entry.me.sync(mine)
  t.alike(
    await keysOf(mine.database, phone.me.id),
    { removed: [], standing: [] },
    'it tells nothing'
  )
  t.ok(await sits(mine, phone), 'and keeps its seat until a device that stands tells')
})

// ─── devices: the rooms nobody has open are told too ──────

async function relaunch(t, peer, opts = {}) {
  const me = await cero(peer.dir, spec, { bootstrap: peer.testnet.bootstrap, ...opts })
  t.teardown(() => me.close().catch(() => {}), { order: 1 })
  return me
}

// what a pass marks a room told with: the root's removed device keys, then those that stand
async function lists(me) {
  const removed = await me.database.getRemovedKeys()
  const standing = (await get(me.devices)).data.flatMap((row) => row.key ?? [])
  return { removed, standing, told: b4a.concat([...removed, ...standing]) }
}

// the root's pass over its closed rooms finished
// a pass told the rooms the device lists the root holds now: each is marked with them
const passed = (me) =>
  waitUntil(async () => {
    const { told } = await lists(me)
    for (const { id } of (await get(me.handles)).data) {
      const { data: row } = await me.device.storage.get('handle-keypairs', id)
      if (!row?.told || !b4a.equals(row.told, told)) return false
    }
    return true
  })

// the tellings written, the lists of the handles read and the rooms opened while `act` runs
async function tally(act, onrevoke = () => {}) {
  const seen = { tellings: 0, lists: 0, opened: 0, rooms: [] }
  const { call, get: read } = Database.prototype
  const ready = SharedContext.prototype._make
  Database.prototype.call = function (op, data) {
    if (op === 'revoke') {
      seen.tellings++
      onrevoke(this)
    }
    return call.call(this, op, data)
  }
  Database.prototype.get = function (name, query) {
    // the joins and leaves are read through the index by state, never as a list of every handle
    if (name === 'handles' && typeof query !== 'string' && query?.state === undefined) seen.lists++
    return read.call(this, name, query)
  }
  // each shared context made once as it opens: every one is a room
  SharedContext.prototype._make = function () {
    seen.opened++
    seen.rooms.push(this)
    return ready.call(this)
  }
  try {
    await act()
  } finally {
    Object.assign(Database.prototype, { call, get: read })
    SharedContext.prototype._make = ready
  }
  return seen
}

// three rooms a device made, closed, and its phone linked
async function closedRooms(t) {
  const a = await ceroOpen(t)
  const ids = []
  for (const name of ['clinic', 'lab', 'ward']) ids.push((await open(a.me.team, { name })).id)
  const phone = await linkTo(t, a)
  await seats(a.me, 2)
  await a.me.close()
  return { a, ids, phone }
}

// each room, opened at a fresh launch, was told the phone is out: its open tells nothing
async function toldAtOpen(t, a, ids, phone) {
  const again = await relaunch(t, a)
  const seen = await tally(async () => {
    for (const id of ids) {
      const room = await open(again.team, { id })
      t.ok(
        names((await keysOf(room.database, again.id)).removed, deviceKey(phone)),
        'the room was told'
      )
    }
    await again.sync()
  })
  t.is(seen.tellings, 0, 'and its open tells nothing again')
}

test('devices: a device removed in the root while three rooms are closed is told to each, none of them handed to the app', async (t) => {
  const { a, ids, phone } = await closedRooms(t)
  const handed = []
  // the 'handle' event is an extension's open(ctx) now
  const me = await relaunch(t, a, {
    extensions: [...spec.extensions, { open: (h) => handed.push(h) }]
  })
  const seen = await tally(async () => {
    await del(me.devices, phone.me.device.id)
    await passed(me)
    await me.device.tasks.flush()
  })
  t.is(seen.tellings, 3, 'each room told once')
  t.is(seen.lists, 0, 'and reads no list of the handles')
  t.alike(handed, [], 'none handed to the app')
  t.is(me.shared._contexts.size, 0, 'and none left open')
  await me.close()
  await toldAtOpen(t, a, ids, phone)
})

test('devices: a close while the pass tells rooms resolves with every room it opened closed, and the next launch goes on', async (t) => {
  const { a, ids, phone } = await closedRooms(t)
  const errors = []
  let me
  let closing = null
  const first = await tally(
    async () => {
      // Relaunch can already be opening rooms for an unfinished pass.
      me = await relaunch(t, a, { onerror: (err) => errors.push(err) })
      await del(me.devices, phone.me.device.id)
      await waitUntil(() => closing !== null)
      await closing
    },
    (db) => {
      if (db.parent === me?.database) closing ??= me.close()
    }
  )
  t.ok(first.rooms.length > 0, 'the pass had rooms open')
  t.ok(
    first.rooms.every((room) => room.closed && room.database.closed),
    'every one closed, its store too, when the close resolves'
  )
  t.alike(errors, [], 'nothing reported')

  const seen = await tally(async () => {
    const again = await relaunch(t, a)
    await passed(again)
    await again.close()
  })
  t.ok(seen.opened > 0, 'the next launch goes on with nothing changed')
  await toldAtOpen(t, a, ids, phone)
})

test('devices: a launch with nothing changed since its rooms were told reads no list of the handles and opens none', async (t) => {
  const { a, phone } = await closedRooms(t)
  const me = await relaunch(t, a)
  await del(me.devices, phone.me.device.id)
  await passed(me)
  await me.close()

  const seen = await tally(async () => {
    const again = await relaunch(t, a)
    await again.device.tasks.flush()
  })
  t.is(seen.lists, 0, 'no list of the handles')
  t.is(seen.opened, 0, 'no room opened')
})

test('devices: a room this device holds no writer in is opened by its pass, which seats it there, and not again at the next pass', async (t) => {
  const a = await ceroOpen(t)
  const room = await open(a.me.team, { name: 'clinic' })
  const b = await ceroOpen(t, { testnet: a.testnet, phrase: await cero.reveal(a.me) })
  const phone = await linkTo(t, a)
  await seats(b.me, 3)
  await waitUntil(async () => (await b.me.database.get('handles', room.id)).data)

  const seen = await tally(async () => {
    await del(a.me.devices, phone.me.device.id)
    // the removal reaches the other device first: until then its pass has nothing new to tell
    await waitUntil(async () => !(await get(b.me.devices, phone.me.device.id)).data)
    await passed(b.me)
    await toldOf(room, phone)
  })
  t.is(seen.opened, 1, 'the device without a writer there opens it')
  t.is(seen.lists, 0, 'through the index by state')
  // the seat is written on that device and gets to this one by replication
  t.ok(await waitUntil(() => sits(room, b)), 'and takes a seat')
  await b.me.close()
  const again = await tally(async () => {
    const next = await relaunch(t, b)
    await next.device.tasks.flush()
  })
  t.is(again.opened, 0, 'the next launch opens none')
})

test('devices: a rename after a removal was told opens no room this device holds no writer in', async (t) => {
  const a = await ceroOpen(t)
  const b = await ceroOpen(t, { testnet: a.testnet, phrase: await cero.reveal(a.me) })
  const phone = await linkTo(t, a)
  await seats(b.me, 3)
  await del(a.me.devices, phone.me.device.id)
  // the removal reaches the other device first: until then its pass has nothing new to tell
  await waitUntil(async () => !(await get(b.me.devices, phone.me.device.id)).data)
  await passed(b.me)
  const room = await open(a.me.team, { name: 'clinic' })
  await waitUntil(async () => (await b.me.database.get('handles', room.id)).data)

  const seen = await tally(async () => {
    await set(b.me.profile, { name: 'bo' })
    await waitUntil(async () => (await get(room.members, a.me.id)).data?.name === 'bo')
    await b.me.device.tasks.flush()
  })
  t.is(seen.opened, 0, 'the room made after the removal stays closed there')
})

test('devices: a device linked after a removal was told takes no seat in a room that holds every removal', async (t) => {
  const a = await ceroOpen(t)
  const room = await open(a.me.team, { name: 'clinic' })
  const phone = await linkTo(t, a)
  await seats(a.me, 2)
  await del(a.me.devices, phone.me.device.id)
  await passed(a.me)
  await toldOf(room, phone)

  const desk = await linkTo(t, a)
  await waitUntil(async () => (await desk.me.database.get('handles', room.id)).data?.encryptionKey)
  // it opens no room, so none of its rooms is marked: its task is what ends
  await desk.me.sync()
  await desk.me.device.tasks.flush()
  t.absent(
    (await desk.me.device.storage.get('handle-keypairs', room.id)).data,
    'the new device opened it not'
  )
  t.absent(await sits(room, desk), 'and holds no seat there')
})

test('devices: rooms no peer serves hold no other room of the pass while they wait, are reported once each, and stay untold', async (t) => {
  const errors = []
  const laptop = await ceroOpen(t, { onerror: (err) => errors.push(err) })
  const phone = await linkTo(t, laptop)
  const lab = await open(phone.me.team, { name: 'lab' })
  await waitUntil(async () => (await laptop.me.database.get('handles', lab.id)).data?.encryptionKey)
  // opened only to be told before: each holds a writer here, used more recently than the lab
  const lost = await addHandles(laptop.me, 5)
  for (const id of lost) {
    await laptop.me.device.storage.put('handle-keypairs', { id, ...Identity.randomKeyPair() })
  }
  const { claim } = Database.prototype
  let release = () => {}
  const gate = new Promise((resolve) => (release = resolve))
  Database.prototype.claim = async function (opts) {
    if (!lost.includes(hid.encode(this.key))) return claim.call(this, opts)
    await gate
    throw Object.assign(new Error('nobody serves it'), { code: 'TIMEOUT' })
  }
  t.teardown(() => {
    release()
    Database.prototype.claim = claim
  })
  const timeouts = () => errors.filter((err) => err.code === 'TIMEOUT').length

  await del(laptop.me.devices, phone.me.device.id)
  const told = await toldOf(lab, phone)
  t.ok(names(told.standing, deviceKey(laptop)), 'a room a peer serves is told while they wait')
  release()
  await waitUntil(() => timeouts() === lost.length)
  await laptop.me.device.tasks.flush()
  t.pass('each reported')

  await laptop.me.sync()
  await laptop.me.device.tasks.flush()
  t.is(timeouts(), lost.length, 'the next pass retries them quietly')
  for (const id of lost) {
    const { data } = await laptop.me.device.storage.get('handle-keypairs', id)
    t.absent(data.told, 'and none is marked told')
  }
})

test('devices: rooms no peer serves wait for a peer a few at a time, and a room a peer serves is told meanwhile', async (t) => {
  const laptop = await ceroOpen(t, { onerror: () => {} })
  const phone = await linkTo(t, laptop)
  const lab = await open(phone.me.team, { name: 'lab' })
  await waitUntil(async () => (await laptop.me.database.get('handles', lab.id)).data?.encryptionKey)
  const lost = await addHandles(laptop.me, 20)
  for (const id of lost) {
    await laptop.me.device.storage.put('handle-keypairs', { id, ...Identity.randomKeyPair() })
  }
  const { claim } = Database.prototype
  let release = () => {}
  const gate = new Promise((resolve) => (release = resolve))
  let waiting = 0
  let peak = 0
  Database.prototype.claim = async function (opts) {
    if (!lost.includes(hid.encode(this.key))) return claim.call(this, opts)
    peak = Math.max(peak, ++waiting)
    try {
      await gate
      throw Object.assign(new Error('nobody serves it'), { code: 'TIMEOUT' })
    } finally {
      waiting--
    }
  }
  t.teardown(() => {
    release()
    Database.prototype.claim = claim
  })

  await del(laptop.me.devices, phone.me.device.id)
  await toldOf(lab, phone)
  t.pass('the room a peer serves is told')
  t.ok(peak <= 8, `at most a few rooms wait at once, not ${peak}`)
  release()
  await laptop.me.device.tasks.flush()
})

test('devices: a room whose telling throws is told at the next pass, and only it', async (t) => {
  const { a, phone } = await closedRooms(t)
  const errors = []
  const me = await relaunch(t, a, { onerror: (err) => errors.push(err) })
  let attempts = 0
  let failing = null
  await tally(
    async () => {
      await del(me.devices, phone.me.device.id)
      await waitUntil(() => attempts >= 3)
      await me.device.tasks.flush()
    },
    (store) => {
      attempts++
      failing ??= store.key
      if (b4a.equals(store.key, failing)) throw new Error('lost')
    }
  )
  t.ok(errors.length > 0, 'the failure reported')
  await me.close()

  const seen = await tally(async () => {
    const again = await relaunch(t, a)
    await again.device.tasks.flush()
    await passed(again)
  })
  t.is(seen.opened, 1, 'the next pass opens the room it failed')
  t.is(seen.tellings, 1, 'and tells it')
})

test('devices: a room open when the pass runs is told by its open and not again by the pass', async (t) => {
  const { a, ids, phone } = await closedRooms(t)
  const me = await relaunch(t, a)
  const room = await open(me.team, { id: ids[0] })
  await waitUntil(() => room.database.writable)
  const seen = await tally(async () => {
    await del(me.devices, phone.me.device.id)
    await passed(me)
    await me.sync()
  })
  t.is(seen.tellings, 3, 'each room told once')
  t.is(seen.opened, 2, 'the pass opens the closed ones')
  await me.close()

  const again = await tally(async () => {
    const next = await relaunch(t, a)
    await next.device.tasks.flush()
  })
  t.is(again.opened, 0, 'and the next launch opens none')
})

test('profile: a rename reaches the member row of a room closed on this device, a member there reads it, and a launch with nothing changed reads no list of its rooms', async (t) => {
  const a = await ceroOpen(t, { maxIdleOpen: 0 })
  await set(a.me.profile, { name: 'alice' })
  const room = await open(a.me.team, { name: 'clinic' })
  const { me: b } = await ceroOpen(t, { testnet: a.testnet })
  const theirs = await open(b.team, { invite: await cero.invite(room, { role: 'member' }) })
  const named = (want) =>
    waitUntil(async () => (await get(theirs.members, a.me.identity.id)).data?.name === want)
  await named('alice')
  await room.close()
  t.is(a.me.shared.contexts.length, 0, 'the room is closed here')

  const seen = await tally(async () => {
    await set(a.me.profile, { name: 'alice north' })
    await named('alice north')
  })
  t.is(seen.opened, 1, 'the pass opened the closed room')
  t.is(seen.lists, 0, 'and read no list of the handles')
  await a.me.close()

  let listed = 0
  const { get: read } = Storage.prototype
  Storage.prototype.get = function (name, query) {
    if (name === 'handle-keypairs' && typeof query !== 'string') listed++
    return read.call(this, name, query)
  }
  try {
    const next = await relaunch(t, a)
    await next.device.tasks.flush()
    await next.close()
  } finally {
    Storage.prototype.get = read
  }
  t.is(listed, 0, 'a launch with nothing changed reads no list of its rooms')
})

test('handles: a room the identity is in is not deleted through its type', async (t) => {
  const { me } = await ceroOpen(t)
  const room = await open(me.team, { name: 'clinic' })
  t.ok(await refused(del(me.team, room.id)), 'refused while in')
  t.ok((await get(me.team, room.id)).data, 'the row stays')
})

test('join: a cancel made just before the app closes takes the request back after it launches again', async (t) => {
  const testnet = await makeTestnet(t)
  const host = await openHandle(t, { testnet })
  const room = await open(host.me.team, { name: 'clinic' })
  const invite = await cero.invite(room, { confirm: true })
  const { me, dir } = await ceroOpen(t, { testnet })
  const joining = open(me.team, { invite }).catch((e) => e)
  const request = await nextRequest(room)
  await cero.suspend(host.me)
  t.ok(await cero.cancel(me, invite))
  t.is((await joining).code, 'CANCELLED')
  await me.close()
  const again = await cero(dir, spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => again.close().catch(() => {}), { order: 5 })
  const row = (await get(again.team, room.id)).data
  t.is(row?.status, STATUS.CANCELLED, 'its row stays while the room is owed the cancel')
  await cero.resume(host.me)
  await waitUntil(async () => (await get(room.requests)).data.length === 0, 10000).catch(() => {})
  t.is((await accept(room, request).catch((e) => e))?.code, 'UNKNOWN', 'nothing left to approve')
  await waitUntil(async () => !(await again.device.storage.get('handle-keypairs', room.id)).data)
  // the writer goes first, then the row: a join that took them over meanwhile keeps its row
  await waitUntil(async () => !(await get(again.team, room.id)).data)
  t.pass('and its row and writer go once the room holds it')
})

test('join: asked again under another invite before the room holds a cancel, a launch takes the first request back and the join under the other invite lands', async (t) => {
  const testnet = await makeTestnet(t)
  const host = await openHandle(t, { testnet })
  const room = await open(host.me.team, { name: 'clinic' })
  const first = await cero.invite(room, { confirm: true })
  const second = await cero.invite(room, { confirm: true })
  const { me, dir } = await ceroOpen(t, { testnet })
  const joining = open(me.team, { invite: first }).catch((e) => e)
  await nextRequest(room)
  // no peer takes the cancel while the app runs
  const { cancel } = Pairing
  Pairing.cancel = () => new Promise(() => {})
  t.teardown(() => void (Pairing.cancel = cancel))
  t.ok(await cero.cancel(me, first))
  t.is((await joining).code, 'CANCELLED')
  open(me.team, { invite: second }).catch(() => {})
  // the join under way keeps its writer and its invite on its row in the device's joins
  const asked = async (root) => (await root.device.storage.get('joins', room.id)).data
  await waitUntil(async () => (await asked(me))?.invite === second)
  await cero.suspend(host.me)
  await me.close()
  Pairing.cancel = cancel
  const again = await cero(dir, spec, { bootstrap: testnet.bootstrap })
  t.teardown(() => again.close().catch(() => {}), { order: 5 })
  await cero.resume(host.me)
  const under = b4a.toHex(Invite.parse(second).id)
  const pending = async () => (await get(room.requests, { status: STATUS.ASKING })).data
  await waitUntil(async () => {
    const data = await pending()
    return data.length === 1 && data[0].invite === under
  })
  t.pass('one request WAITS, under the other invite')
  await accept(room, (await pending())[0])
  await waitUntil(async () => (await get(again.team, room.id)).data?.status === STATUS.IN)
  t.pass('and the join under it lands')
  await waitUntil(async () => (await again.device.storage.get('asks')).data.length === 0)
  t.pass('and no request of this device is left to take back')
})
