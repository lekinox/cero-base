// From the repository root, run node packages/cero/example/verbs.js.
// Each device gets a new temporary store. Only Bluetooth and WebRTC are simulated.
import test from 'brittle'
import { promises as fs } from 'fs'
import { fileURLToPath, pathToFileURL } from 'url'
import createTestnet from '@hyperswarm/testnet'
import { makeMockBluetooth } from 'ble-swarm/mock.js'
import crypto from 'hypercore-crypto'
import { cero, t } from '@cero-base/cero'
import { build } from '@cero-base/cero/build'
import { bundled, calls } from '@cero-base/cero/extensions'
import { webrtc } from '../test/fixtures/webrtc.js'

const schema = {
  notes: t.collection({ text: t.string, title: t.string }),
  publish: t.action({ text: t.string }),
  room: { messages: t.collection({ text: t.string }) }
}

test('Cero on a private test network', { timeout: 90000 }, async (check) => {
  const prefix = new URL('../test/fixtures/.build-verbs-', import.meta.url)
  const dir = await fs.mkdtemp(fileURLToPath(prefix))
  check.teardown(() => fs.rm(dir, { recursive: true, force: true }), { order: 100 })
  const extensions = [...bundled, calls(), { setup: rules }]
  await build(dir + '/spec', schema, { extensions })
  const { spec } = await import(pathToFileURL(dir + '/spec/index.js').href)
  const net = await createTestnet(3)
  check.teardown(() => net.destroy(), { order: 100 })
  const bluetooth = { backend: makeMockBluetooth() }

  async function device(rtc) {
    const path = await check.tmp()
    check.is(await cero.peek(path, spec), null, 'the store starts empty')
    const me = await cero(path, spec, {
      bootstrap: net.bootstrap,
      extensions,
      bluetooth,
      webrtc: rtc,
      onerror: (err) => check.fail(err.message)
    })
    check.teardown(() => cero.close(me))
    return me
  }

  const rtc = webrtc()
  const alice = await device(rtc)
  const bob = await device(webrtc())
  await notes(check, alice)
  await mail(check, alice, bob)
  await invitations(check, alice, bob)
  await chat(check, alice, bob, rtc)
  await devices(check, alice, device)
})

// A watch gives the current value first. Returning from the loop closes it.
async function until(ref, match) {
  for await (const { data } of cero.watch(ref)) {
    const result = match(data)
    if (result) return result
  }
  throw new Error('Watch ended before ' + ref.name + ' matched')
}

// Every device must apply the same rules, including when it replays an existing log.
function rules(me) {
  return cero.hook(me.publish, {
    before: ({ row }) => !!row.text.trim(),
    after: ({ row, put }) => put(me.notes, { id: 'published', text: row.text })
  })
}

async function notes(check, me) {
  check.ok(await cero.supports(me.notes, 'title'))
  const draft = { id: 'draft', title: 'Draft', text: 'Hello' }
  const { data: created } = await cero.put(me.notes, draft)
  check.is(created.createdBy, me.id)
  check.is(created.updatedBy, me.id)
  await cero.set(me.notes, { id: 'draft', text: 'Hi' })
  check.is((await cero.get(me.notes, 'draft')).data.title, 'Draft', 'set keeps other fields')
  await cero.put(me.notes, { id: 'draft', text: 'Goodbye' })
  check.absent((await cero.get(me.notes, 'draft')).data.title, 'put replaces the row')

  await check.exception(
    cero.transact(me, async (batch) => {
      await cero.del(batch.notes, 'draft')
      await cero.call(batch.publish, { text: '' })
    }),
    /REFUSED/
  )
  check.is(
    (await cero.get(me.notes, 'draft')).data.text,
    'Goodbye',
    'a refused action rolls back the delete'
  )
  await cero.transact(me, async (batch) => {
    await cero.call(batch.publish, { text: 'Ready' })
    await cero.del(batch.notes, 'draft')
  })
  check.alike(
    (await cero.get(me.notes)).data.map((row) => row.text),
    ['Ready']
  )
}

async function mail(check, alice, bob) {
  await cero.discover(alice)
  await cero.discover(bob)
  const peer = await until(alice.nearby, (rows) => rows.find((row) => row.id === bob.id))
  check.is(peer.id, bob.id, 'Alice found Bob nearby')
  await cero.discover(alice, false)
  await cero.discover(bob, false)

  const secret = crypto.randomBytes(32)
  const message = Promise.withResolvers()
  const stop = cero.receive(bob, secret, (value, { from }) => message.resolve({ value, from }))
  await cero.send(alice, cero.derive(secret), 'Hello')
  check.alike(await message.promise, { value: 'Hello', from: alice.id })
  await stop()
  await cero.suspend(bob)
  await cero.resume(bob)
}

const pending = (ctx) =>
  until(ctx.requests, (rows) => rows.find((row) => row.status === cero.STATUS.ASKING))

async function invitations(check, alice, bob) {
  const first = await cero.open(alice.room, { name: 'Plans' })
  const invite = await cero.invite(first, { confirm: true })
  const cancelled = check.exception(cero.open(bob.room, { invite }), /CANCELLED/)
  await pending(first)
  await cero.cancel(bob, invite)
  await cancelled

  const second = await cero.open(alice.room, { name: 'Drafts' })
  const code = await cero.invite(second, { confirm: true })
  const denied = check.exception(cero.open(bob.room, { invite: code }), /DENIED/)
  await cero.decline(second, await pending(second), { reason: 'Private drafts' })
  await denied

  const third = await cero.open(alice.room, { name: 'Archive' })
  const expired = await cero.invite(third)
  await cero.revoke(third, expired)
  await check.exception(cero.open(bob.room, { invite: expired }), /DENIED/)
}

async function chat(check, alice, bob, rtc) {
  const room = await cero.open(alice.room, { name: 'Friends' })
  const invite = await cero.invite(room, { confirm: true })
  const joining = cero.open(bob.room, { invite })
  const request = await pending(room)
  await cero.accept(room, request)
  const joined = await joining
  await cero.activate(room)
  await cero.rotate(room)
  await cero.put(room.messages, { text: 'Can you talk?' })
  await until(joined.messages, (rows) => rows.length)
  await cero.close(joined)
  const theirs = await cero.open(bob.room, { id: room.id })
  check.is(
    (await cero.get(theirs.messages)).data[0].text,
    'Can you talk?',
    'close keeps membership and messages'
  )

  const first = await cero.calls.dial(room)
  const ring = await until(bob.local.rings, (rows) => rows.find((row) => row.id === room.id))
  await cero.calls.decline(theirs, ring, { reason: 'Busy' })
  if (!first.closed) await new Promise((resolve) => first.signal.addEventListener('abort', resolve))

  const line = await cero.calls.dial(room, { stream: rtc.camera() })
  const { RINGING, ANSWERED, CONNECTED } = cero.STATUS
  const { data: current } = await cero.get(line.call)
  check.is(current.status, RINGING)
  const live = await cero.get(room.calls, { status: [RINGING, ANSWERED], limit: 1 })
  check.is(live.data[0].id, current.id)
  const answer = await cero.calls.dial(theirs)
  await until(answer.peers, ([peer]) => peer?.status === cero.STATUS.CONNECTED && peer.stream)
  const { data: peers } = await cero.get(answer.peers, { status: CONNECTED })
  check.is(peers[0].memberId, alice.id)
  await cero.calls.mute(line.audio)
  await until(answer.peers, ([peer]) => peer?.audio === false)
  await cero.calls.share(line.screen, rtc.screen())
  await until(answer.peers, ([peer]) => peer?.screen)
  await cero.calls.share(line.screen, null)
  await until(answer.peers, ([peer]) => peer?.screen === null)
  await cero.calls.leave(answer)
  check.absent(line.closed, 'Bob left the call and Alice is still on it')
  await cero.calls.end(line)
  check.ok(line.closed, 'Alice ended the call')
  await cero.activate(room, false)
  await cero.leave(theirs)
  check.alike((await cero.get(bob.room)).data, [], 'Bob left the room')
}

async function devices(check, phone, device) {
  // Both switches below replace disposable stores. Never log a recovery phrase.
  const laptop = await device()
  const invite = await cero.invite(phone)
  const pairing = Promise.withResolvers()
  const linking = cero.switch(laptop, { invite, onpairing: pairing.resolve })
  const id = await pairing.promise
  const request = await until(phone.requests, (rows) =>
    rows.find((row) => row.id === id && row.status === cero.STATUS.ASKING)
  )
  await cero.accept(phone, request)
  const linked = await linking
  check.is(linked.id, phone.id, 'the laptop joined the phone’s identity')
  await until(linked.notes, (rows) => rows.some((row) => row.id === 'published'))
  check.alike(
    (await cero.get(linked.notes)).data,
    (await cero.get(phone.notes)).data,
    'linking preserves published notes'
  )
  await until(phone.devices, (rows) => rows.length === 2)
  await cero.erase(linked.device)
  await until(phone.devices, (rows) => rows.length === 1)

  const phrase = await cero.reveal(phone)
  const recovered = await cero.switch(await device(), { phrase })
  check.teardown(() => cero.close(recovered))
  check.is(recovered.id, phone.id, 'the phrase restored the same identity')
  await until(recovered.notes, (rows) => rows.some((row) => row.id === 'published'))
  check.alike(
    (await cero.get(recovered.notes)).data,
    (await cero.get(phone.notes)).data,
    'recovery preserves published notes'
  )
}
