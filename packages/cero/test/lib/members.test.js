import { STATUS } from '../../src/index.js'
import b4a from 'b4a'
import { Identity, Invite, Pairing } from '@cero-base/core'
import { Pass } from '@cero-base/core/pairing'
import { get, put, open, close, invite } from '../../src/operators/index.js'
import { test, waitFor, joined, second } from '../utils.js'

// an offer left for `bob` in `general`, sealed to his device, under an invite `plans` never holds
function strayOffer(general, plans, bob, createdAt = Date.now()) {
  const { key, encryptionKey, address } = plans.database
  const link = { key: Identity.randomBytes(32), length: 1 }
  const code = Invite.create({ key, address, own: true, link }).toString()
  const devices = [{ key: bob.identity.device.publicKey }]
  const pass = Pass.seal(devices, { invite: code, key, encryptionKey, data: b4a.from('team') })
  const id = b4a.toHex(Identity.randomBytes(16))
  return general.database.call('add-pass', { id, to: bob.identity.id, pass, createdAt })
}

test('the looks begun from a shared context end with it: what they opened to read is closed', async (t) => {
  const { alice, bob, room: general, theirs } = await joined(t, { handles: { idle: 0 } })
  const plans = await open(alice.team, { name: 'Plans' })
  const read = bob.shared.read.bind(bob.shared)
  const readers = []
  bob.shared.read = (...args) => readers[readers.push(read(...args)) - 1]

  await strayOffer(general, plans, bob)
  await waitFor(() => readers.length === 1 && readers[0].opened)
  t.absent((await get(bob.handles, plans.id)).data, 'its invite never shows: nothing is joined')
  await close(theirs)
  t.ok(readers[0].closed, 'closed with it')
  t.is(theirs.pair._watching.size, 0, 'and no look is left')
  await close(bob)
  await close(alice)
})

test('an offer whose look cannot open is reported, and another for the same shared context is still taken', async (t) => {
  const errors = []
  const launch = { handles: { idle: 0 }, onerror: (err) => errors.push(err.message) }
  const { alice, bob, room: general, theirs } = await joined(t, launch)
  const plans = await open(alice.team, { name: 'Plans' })
  await close(theirs)
  await invite(plans, { to: bob.identity.id, from: general })
  await strayOffer(general, plans, bob, Date.now() + 60000)

  const read = bob.shared.read.bind(bob.shared)
  let looks = 0
  bob.shared.read = (...args) => {
    const reader = read(...args)
    if (++looks === 1) reader.ready = () => Promise.reject(new Error('no such store'))
    return reader
  }
  await open(bob.team, { id: general.id })
  await waitFor(async () => (await get(bob.handles, plans.id)).data?.status === STATUS.IN)
  t.pass('in, by the offer that could be read')
  t.ok(errors.includes('no such store'), 'and the one that could not is reported')
  await close(bob)
  await close(alice)
})

test('linked devices taking the same pass can both join', async (t) => {
  const { alice, bob, room: general, opts } = await joined(t)
  const laptop = await second(bob, await t.tmp(), opts)
  t.teardown(() => Promise.all([laptop.close(), bob.close(), alice.close()]))
  await open(laptop.team, { id: general.id })
  await waitFor(async () => (await get(general.devices)).data.length === 3)
  const plans = await open(alice.team, { name: 'Plans' })

  // Let both devices read the same pass before either publishes its keys.
  const gate = Promise.withResolvers()
  const { write } = Pairing
  let taking = 0
  Pairing.write = async (...args) => {
    taking++
    await gate.promise
    return write(...args)
  }
  try {
    await invite(plans, { from: general, to: bob.id })
    await waitFor(() => taking === 2)
    for (const me of [bob, laptop]) {
      t.absent((await get(me.handles, plans.id)).data.writer, 'the pass belongs to both devices')
    }
  } finally {
    Pairing.write = write
    gate.resolve()
  }

  for (const me of [bob, laptop]) {
    await waitFor(async () => (await get(me.handles, plans.id)).data?.status === STATUS.IN)
    const room = await open(me.team, { id: plans.id })
    await put(room.messages, { text: me === bob ? 'phone' : 'laptop' })
    t.ok(room.database.writable, 'the device can write')
  }
  const messages = await waitFor(async () => {
    const { data } = await get(plans.messages)
    return data.length === 2 && data
  })
  t.alike(messages.map((row) => row.text).sort(), ['laptop', 'phone'])
  t.is((await get(plans.devices)).data.length, 3, 'one writer per device')
  t.is((await get(plans.members)).data.length, 2, 'one member on both devices')
})
