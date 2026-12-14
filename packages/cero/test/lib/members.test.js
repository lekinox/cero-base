import test from 'brittle'
import { STATUS } from '../../src/index.js'
import b4a from 'b4a'
import { Identity, Invite } from '@cero-base/core'
import { Pass } from '@cero-base/core/pairing'
import { get, open, close, invite } from '../../src/operators/index.js'
import { waitFor, joined } from '../utils.js'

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
