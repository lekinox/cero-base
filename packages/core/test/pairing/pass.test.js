import test from 'brittle'
import b4a from 'b4a'
import c from 'compact-encoding'

import { Identity } from '../../src/identity/index.js'
import { Invite, STAMPED } from '../../src/pairing/invite.js'
import { Pass } from '../../src/pairing/index.js'
import { wraps } from '../../src/database/encryption.js'
import { MAX_PASS } from '../../src/lib/constants.js'

const key = Identity.randomBytes(32)
const link = { key: Identity.randomBytes(32), length: 1 }
const fields = (extra = {}) => ({
  invite: Invite.create({ key, address: Identity.randomBytes(32), own: true, link }).toString(),
  key,
  encryptionKey: Identity.randomBytes(32),
  epochs: [{ epoch: 1, stamp: 2, entropy: Identity.randomBytes(32) }],
  data: b4a.from('team'),
  ...extra
})
const device = (identity) => ({ key: identity.device.publicKey })

test('pass: reusing a device key buffer seals and addresses the next pass to the new device', async (t) => {
  const phone = new Identity({ bare: true })
  const laptop = new Identity({ bare: true })
  await Promise.all([phone.ready(), laptop.ready()])
  const key = b4a.from(phone.device.publicKey)
  const data = fields()
  const first = Pass.seal([{ key }], data)
  key.set(laptop.device.publicKey)
  const second = Pass.seal([{ key }], data)
  t.alike(Pass.open(phone, first), data)
  t.is(Pass.open(phone, second), null)
  t.alike(Pass.open(laptop, second), data)
})

test('pass: each device it is sealed to opens what it carries, and a device it is not sealed to nothing', async (t) => {
  const [phone, laptop, other] = [new Identity(), new Identity(), new Identity()]
  await Promise.all([phone, laptop, other].map((identity) => identity.ready()))
  const sealed = fields()
  const pass = Pass.seal([device(phone), device(laptop)], sealed)
  t.alike(Pass.open(phone, pass), sealed)
  t.alike(Pass.open(laptop, pass), sealed, 'a second device')
  t.is(Pass.open(other, pass), null)
  const bare = Pass.open(phone, Pass.seal([device(phone)], fields({ epochs: undefined })))
  t.alike(bare.epochs, [], 'no epochs: none')
})

test('pass: a key no device holds the secret of gets no box, the others theirs', async (t) => {
  const phone = new Identity()
  await phone.ready()
  const pass = Pass.seal([{ key: b4a.alloc(32) }, device(phone)], fields())
  t.is(c.decode(wraps, pass).length, 1, 'one box')
  t.ok(Pass.open(phone, pass))
})

test('pass: what is not one is INVALID, sealed or opened', async (t) => {
  const phone = new Identity()
  await phone.ready()
  t.exception(() => Pass.seal([{ key: b4a.alloc(31) }], fields()), /INVALID/, 'a key of no size')
  t.exception(() => Pass.seal([device(phone)], fields({ invite: 'nope' })), /INVALID/)
  const other = Identity.randomBytes(32)
  t.exception(
    () => Pass.seal([device(phone)], fields({ key: other })),
    /INVALID/,
    'keys of another room'
  )
  t.exception(() => Pass.open(phone, b4a.from('junk')), /INVALID/)
  const box = Identity.seal(phone.device.publicKey, b4a.from('junk'))
  const junk = c.encode(wraps, [{ id: phone.device.id, box }])
  t.exception(() => Pass.open(phone, junk), /INVALID/, 'a box that opens to junk')
})

test('pass sizing agrees with sealing at the exact room limit', (t) => {
  const devices = [{ key: Identity.randomKeyPair().publicKey }]
  const max = Number.MAX_SAFE_INTEGER
  const invite = new Invite({
    key,
    version: STAMPED,
    expires: max,
    stamp: max,
    own: true,
    address: Identity.randomKeyPair().publicKey,
    seed: key,
    link: { key, length: max }
  }).toString()
  const keys = { key, encryptionKey: Identity.randomBytes(32), data: b4a.alloc(1024) }
  const size = Pass.seal(devices, { ...keys, invite }).byteLength
  const limit = MAX_PASS - size + keys.data.byteLength
  for (const extra of [-1, 0, 1]) {
    const input = { ...keys, data: b4a.alloc(limit + extra) }
    t.is(Pass.seal(devices, { ...input, invite }).byteLength, MAX_PASS + extra)
    t.is(Pass.fits(devices, input), extra <= 0)
  }
})

test('pass: whether one fits what a room keeps is known before its invite exists, and holds once it does', async (t) => {
  const phone = new Identity()
  await phone.ready()
  const { invite, ...keys } = fields()
  const entropy = Identity.randomBytes(32)
  const epochs = (n) =>
    Array.from({ length: n }, (_, i) => ({ epoch: i + 1, stamp: i + 2, entropy }))
  t.ok(Pass.fits([device(phone)], keys))
  t.absent(Pass.fits([device(phone)], { ...keys, epochs: epochs(2000) }), 'too many keys')
  let n = 1600
  while (Pass.fits([device(phone)], { ...keys, epochs: epochs(n + 1) })) n++
  const sealed = Pass.seal([device(phone)], { ...keys, epochs: epochs(n), invite })
  t.ok(sealed.byteLength <= MAX_PASS, 'the most that fits, sealed with a real invite, is kept')
})
