import test from 'brittle'
import b4a from 'b4a'
import bip39 from 'bip39-mnemonic'
import { Identity } from '../../src/identity/index.js'
import { lifecycle } from '../helpers/index.js'

const KNOWN_PHRASE =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'

// ─── construction ─────────────────────────────────────────────────────────

test('a stored identity owns the validated proof, device, seed and keys', async (t) => {
  const owner = new Identity()
  await owner.ready()
  const device = Identity.randomKeyPair()
  const proof = owner.link(device.publicKey)
  t.exception(() => new Identity({ device, proof }), /INVALID/)
  const publicKey = b4a.from(owner.publicKey)
  const encryptionKey = b4a.from(owner.encryptionKey)
  const seed = b4a.from(owner.seed)
  const linked = new Identity({ publicKey, encryptionKey, proof, device, seed })
  for (const bytes of [publicKey, encryptionKey, proof, device.secretKey, device.publicKey, seed]) {
    bytes.fill(0)
  }
  await linked.ready()
  t.is(linked.id, owner.id)
  t.is(linked.toPhrase(), owner.toPhrase())
  t.alike(linked.encryptionKey, owner.encryptionKey)
  const message = b4a.from('signed')
  t.ok(Identity.verify(linked.sign(message), message, owner.publicKey))
})

test('an empty sealed message can be opened only by its recipient', async (t) => {
  const me = new Identity({ bare: true })
  const other = new Identity({ bare: true })
  const empty = b4a.alloc(0)
  const box = Identity.seal(me.device.publicKey, empty)
  t.alike(me.unseal(box), empty)
  t.is(other.unseal(box), null)
})

test('sealing follows the current bytes when a public key buffer is reused', async (t) => {
  const a = new Identity({ bare: true })
  const b = new Identity({ bare: true })
  await Promise.all([a.ready(), b.ready()])
  const key = b4a.from(a.device.publicKey)
  const data = b4a.from('private')
  const first = Identity.seal(key, data)
  key.set(b.device.publicKey)
  const second = Identity.seal(key, data)
  t.alike(a.unseal(first), data)
  t.is(a.unseal(second), null)
  t.alike(b.unseal(second), data)
  key.fill(0)
  t.absent(Identity.sealable(key))
})

test(`lifecycle: new Identity({ … }), ready opens it and close closes it, each once`, async (t) => {
  await lifecycle(t, new Identity())
})

test('new: its device and seed are there from the start, the keys it derives once ready', async (t) => {
  const identity = new Identity()
  t.is(identity.device.publicKey.length, 32)
  t.is(identity.seed.byteLength, 16)
  t.is(identity.id, null)
  t.is(identity.publicKey, null)
  t.is(identity.proof, null)
  await identity.ready()
  t.is(typeof identity.id, 'string')
  await identity.close()
  t.is(typeof identity.id, 'string', 'it holds nothing open: closed, it is the same')
})

test('new: a fresh identity', async (t) => {
  const identity = new Identity()
  await identity.ready()
  t.ok(identity instanceof Identity)
  t.is(typeof identity.id, 'string')
  t.is(identity.publicKey.length, 32)
  t.is(identity.encryptionKey.length, 32)
  t.is(identity.topic.length, 32)
  t.is(identity.toPhrase().split(' ').length, 12)
  const other = new Identity()
  await other.ready()
  t.unlike(other.id, identity.id, 'a different one each time')

  t.is(identity.secretKey, undefined, 'the identity secret is dropped once the device is attested')
  t.is(identity.device.publicKey.length, 32, 'this device has its own keypair')
  t.is(identity.device.secretKey.length, 64)
  t.ok(b4a.isBuffer(identity.proof), 'and a proof chaining it to the identity')
  t.alike(Identity.verify(identity.proof, null, identity.publicKey), {
    identity: identity.publicKey,
    device: identity.device.publicKey
  })
})

test('new: words sizes a fresh one, 12 or 24', async (t) => {
  const identity = new Identity({ words: 24 })
  await identity.ready()
  t.is(identity.toPhrase().split(' ').length, 24)
  t.exception(() => new Identity({ words: 13 }), /must be 12 or 24/)
})

test('new: the same seed restores the same identity', async (t) => {
  const identity = new Identity()
  await identity.ready()
  const again = new Identity({ seed: identity.seed })
  await again.ready()
  t.is(again.id, identity.id)
  t.alike(again.encryptionKey, identity.encryptionKey)
  t.alike(again.topic, identity.topic)
  t.unlike(again.device.id, identity.device.id, 'a device of its own, attested by the identity')
  t.alike(Identity.verify(again.proof, null, identity.publicKey)?.device, again.device.publicKey)
  const long = Identity.randomBytes(32)
  const wide = new Identity({ seed: long })
  await wide.ready()
  t.is(wide.toPhrase().split(' ').length, 24, '32 bytes, a 24-word phrase')
})

test('keyPair: the identity keypair the seed writes, for the pointer core alone', async (t) => {
  const identity = new Identity()
  await identity.ready()
  const pair = await Identity.keyPair(identity.seed)
  t.alike(pair.publicKey, identity.publicKey)
  t.is(pair.secretKey.byteLength, 64)
})

test('new: one given a proof is the identity as that device holds it, with nothing derived', async (t) => {
  const a = new Identity()
  await a.ready()
  const device = Identity.randomKeyPair()
  const proof = a.link(device.publicKey)
  const { publicKey, encryptionKey } = a
  const stored = new Identity({ publicKey, encryptionKey, device, proof })
  t.alike(stored.publicKey, publicKey, 'what it was given is there from the start')
  t.is(stored.id, null)
  await stored.ready()
  t.is(stored.id, a.id)
  t.alike(stored.topic, a.topic)
  t.alike(stored.encryptionKey, encryptionKey)
  t.alike(stored.proof, proof, 'the proof it was given, not one of its own')
  t.is(stored.seed, null)
  const creator = new Identity({ publicKey, encryptionKey, device, proof, seed: a.seed })
  await creator.ready()
  t.alike(creator.seed, a.seed, 'the creating device keeps its seed')
  t.alike(creator.proof, proof)
})

test('new: a seed that is not 16 or 32 bytes throws', (t) => {
  for (const seed of [KNOWN_PHRASE, b4a.alloc(8), b4a.alloc(64), 123, { length: 32 }]) {
    t.exception(() => new Identity({ seed }), /seed must be 16 or 32 bytes/)
  }
})

test('toSeed and toPhrase: the phrase is the seed written out', async (t) => {
  const seed = Identity.toSeed(KNOWN_PHRASE)
  t.is(seed.byteLength, 16)
  t.is(Identity.toPhrase(seed), KNOWN_PHRASE)
  const identity = new Identity({ seed })
  await identity.ready()
  t.is(identity.toPhrase(), KNOWN_PHRASE)
  for (const phrase of ['not a real phrase', '', 'zzz '.repeat(12).trim(), null]) {
    t.exception(() => Identity.toSeed(phrase), /BIP-39 mnemonic/)
  }
})

// ─── instance ─────────────────────────────────────────────────────────────

test('its keys never change once ready', async (t) => {
  const me = new Identity()
  await me.ready()
  for (const name of ['id', 'publicKey', 'encryptionKey', 'topic', 'device', 'proof', 'seed']) {
    t.exception.all(() => {
      me[name] = 'tampered'
    }, name)
  }
})

test('topic is deterministic per identity', async (t) => {
  const me = new Identity({ seed: Identity.toSeed(KNOWN_PHRASE) })
  await me.ready()
  const other = new Identity({ seed: Identity.toSeed(KNOWN_PHRASE) })
  await other.ready()
  t.alike(b4a.toBuffer(me.topic), b4a.toBuffer(other.topic))
})

test('topic differs for different identities', async (t) => {
  const a = new Identity()
  await a.ready()
  const b = new Identity()
  await b.ready()
  t.unlike(b4a.toHex(a.topic), b4a.toHex(b.topic))
})

// ─── sign / verify ────────────────────────────────────────────────────────

test('sign: a proof the device signs, verified back to the identity', async (t) => {
  const me = new Identity()
  await me.ready()
  const other = new Identity()
  await other.ready()
  const msg = b4a.from('hello')
  const proof = me.sign(msg)
  t.ok(b4a.isBuffer(proof))
  t.alike(Identity.verify(proof, msg, me.publicKey), {
    identity: me.publicKey,
    device: me.device.publicKey
  })
  t.is(Identity.verify(proof, msg, other.publicKey), null, 'another identity')
  t.is(Identity.verify(proof, b4a.from('hellp'), me.publicKey), null, 'tampered message')
  t.is(Identity.verify(me.proof, msg, me.publicKey), null, 'a chain alone signs no data')
  const tampered = b4a.from(proof)
  tampered[tampered.byteLength - 1] ^= 0xff
  t.is(Identity.verify(tampered, msg, me.publicKey), null, 'tampered proof')
  t.is(Identity.verify(b4a.from('garbage'), msg, me.publicKey), null, 'not a proof, no throw')
  t.alike(Identity.verify(proof, msg).identity, me.publicKey, 'the identity read off the proof')
})

test('link: a device attests another, which signs for the identity and links further', async (t) => {
  const a = new Identity()
  await a.ready()
  const laptop = Identity.randomKeyPair()
  const b = new Identity({
    publicKey: a.publicKey,
    encryptionKey: a.encryptionKey,
    device: laptop,
    proof: a.link(laptop.publicKey)
  })
  await b.ready()
  t.is(b.id, a.id)
  t.is(b.seed, null, 'a linked device never has the seed')
  t.exception(() => b.toPhrase(), /no phrase on this device/)
  const msg = b4a.from('from the laptop')
  t.alike(Identity.verify(b.sign(msg), msg, a.publicKey), {
    identity: a.publicKey,
    device: laptop.publicKey
  })

  const phone = Identity.randomKeyPair()
  const c = new Identity({ ...b, device: phone, proof: b.link(phone.publicKey) })
  await c.ready()
  t.alike(Identity.verify(c.sign(msg), msg, a.publicKey)?.device, phone.publicKey, 'depth 3')
})

test('bare: a fresh device by default, and a seed makes it the identity of the seed', async (t) => {
  const bare = new Identity({ bare: true })
  t.is(bare.seed, null, 'no seed is made for it')
  await bare.ready()
  t.alike(bare.publicKey, bare.device.publicKey)
  t.is(bare.encryptionKey, null)
  const seed = Identity.randomBytes(16)
  const seeded = new Identity({ seed, bare: true })
  const plain = new Identity({ seed })
  await seeded.ready()
  await plain.ready()
  t.is(seeded.id, plain.id)
})

test('bare: a device with no identity yet signs as itself, until one attests it', async (t) => {
  const device = Identity.randomKeyPair()
  const bare = new Identity({ device, bare: true })
  await bare.ready()
  t.alike(bare.publicKey, device.publicKey, 'its own key stands for the identity')
  t.is(bare.seed, null)
  const msg = b4a.from('knock')
  t.alike(Identity.verify(bare.sign(msg), msg), {
    identity: device.publicKey,
    device: device.publicKey
  })
  const a = new Identity()
  await a.ready()
  const proof = a.link(device.publicKey)
  const linked = new Identity({ publicKey: a.publicKey, encryptionKey: null, device, proof })
  await linked.ready()
  t.is(linked.id, a.id, 'attested, the same device is hers')
})

test('chain: the keys a proof chains through, the identity first', async (t) => {
  const a = new Identity()
  await a.ready()
  const laptop = Identity.randomKeyPair()
  const b = new Identity({ ...a, seed: null, device: laptop, proof: a.link(laptop.publicKey) })
  await b.ready()
  const phone = Identity.randomKeyPair()
  const c = new Identity({ ...b, device: phone, proof: b.link(phone.publicKey) })
  await c.ready()
  const keys = [a.publicKey, a.device.publicKey, laptop.publicKey, phone.publicKey]
  t.alike(Identity.chain(c.proof), keys)
  t.alike(Identity.chain(c.sign(b4a.from('x'))), keys, 'a data proof carries the same chain')
  t.alike(Identity.chain(b4a.from('garbage')), [], 'not a proof, no throw')
})

test('proof: it must end at the device and at the identity', async (t) => {
  const a = new Identity()
  await a.ready()
  const other = new Identity()
  await other.ready()
  const laptop = Identity.randomKeyPair()
  const proof = a.link(laptop.publicKey)
  const fields = { publicKey: a.publicKey, encryptionKey: a.encryptionKey, device: laptop, proof }
  t.exception(() => new Identity({ ...fields, device: Identity.randomKeyPair() }), /proof/)
  t.exception(() => new Identity({ ...fields, publicKey: other.publicKey }), /proof/)
  t.exception(() => new Identity({ ...fields, proof: b4a.from('garbage') }), /proof/)
  t.ok(new Identity(fields) instanceof Identity)
})

// ─── randomness ───────────────────────────────────────────────────────────

test('randomBytes: returns the requested size', (t) => {
  t.is(Identity.randomBytes().length, 32)
  t.is(Identity.randomBytes(16).length, 16)
  t.is(Identity.randomBytes(64).length, 64)
})

test('randomBytes: returns different bytes on each call', (t) => {
  const a = Identity.randomBytes(32)
  const b = Identity.randomBytes(32)
  t.unlike(b4a.toHex(a), b4a.toHex(b))
})

test('randomKeyPair: returns valid ed25519 keypair', (t) => {
  const { publicKey, secretKey, id } = Identity.randomKeyPair()
  t.is(publicKey.length, 32)
  t.is(secretKey.length, 64)
  t.is(typeof id, 'string')
})

test('randomKeyPair: different on each call', (t) => {
  const a = Identity.randomKeyPair()
  const b = Identity.randomKeyPair()
  t.unlike(a.id, b.id)
})

// ─── derivation properties ────────────────────────────────────────────────

test('encryptionKey is derived independently from publicKey', async (t) => {
  const me = new Identity({ seed: Identity.toSeed(KNOWN_PHRASE) })
  await me.ready()
  // Encryption key shouldn't equal publicKey
  t.unlike(b4a.toHex(me.publicKey), b4a.toHex(me.encryptionKey))
  // But it should be deterministic
  const other = new Identity({ seed: Identity.toSeed(KNOWN_PHRASE) })
  await other.ready()
  t.alike(b4a.toBuffer(me.encryptionKey), b4a.toBuffer(other.encryptionKey))
})

test('id is z32-encoded publicKey', async (t) => {
  const me = new Identity()
  await me.ready()
  // z32 encoding of 32 bytes is 52 characters
  t.is(me.id.length, 52)
  // It only contains z32 alphabet (no '0', '2', 'v', 'l', etc.)
  t.ok(/^[ybndrfg8ejkmcpqxot1uwisza345h769]+$/.test(me.id))
})

// ─── BIP39 language coverage ──────────────────────────────────────────────
//
// bip39-mnemonic's mnemonicToEntropy auto-detects the wordlist, so any
// BIP39 phrase in a supported language should derive to the same seed
// and thus the same Identity.

const LANGUAGES = ['english', 'spanish', 'french', 'italian', 'japanese']

test('create: each BIP39 language maps the same entropy to the same identity', async (t) => {
  const en = new Identity({ seed: Identity.toSeed(KNOWN_PHRASE) })
  await en.ready()
  const entropy = bip39.mnemonicToEntropy(KNOWN_PHRASE)

  for (const language of LANGUAGES) {
    const phrase = bip39.entropyToMnemonic(entropy, { language })
    const id = new Identity({ seed: Identity.toSeed(phrase) })
    await id.ready()
    t.alike(b4a.toBuffer(id.publicKey), b4a.toBuffer(en.publicKey), `${language} → same identity`)
  }
})

test('create: a japanese phrase (ideographic space delimiter) is accepted', async (t) => {
  const entropy = bip39.mnemonicToEntropy(KNOWN_PHRASE)
  const jp = bip39.entropyToMnemonic(entropy, { language: 'japanese' })
  t.ok(jp.includes('　'), 'japanese phrase uses ideographic space')
  const id = new Identity({ seed: Identity.toSeed(jp) })
  await id.ready()
  const en = new Identity({ seed: Identity.toSeed(KNOWN_PHRASE) })
  await en.ready()
  t.alike(b4a.toBuffer(id.publicKey), b4a.toBuffer(en.publicKey))
})

// the device secret, encryptionKey and seed must not be enumerable: one
// JSON.stringify or structured logger would leak the whole identity
test('serialization redacts key material', async (t) => {
  const id = new Identity()
  await id.ready()
  t.alike(JSON.parse(JSON.stringify(id)), { id: id.id }, 'toJSON exposes only the public id')

  const shown = id[Symbol.for('nodejs.util.inspect.custom')]()
  t.is(shown, `Identity(${id.id})`, 'inspect shows only the id')
  t.absent(shown.includes(b4a.toHex(id.device.secretKey)), 'no secret bytes in inspect')
  t.absent(shown.includes(b4a.toHex(id.seed)), 'nor the seed')
})

// ─── sealed boxes (key-rotation envelopes) ─────────────────────────────────

test('seal/unseal: only the addressed device opens it, not another of the identity', async (t) => {
  const alice = new Identity()
  await alice.ready()
  const eve = new Identity()
  await eve.ready()
  const secret = Identity.randomBytes(32)

  const box = Identity.seal(alice.device.publicKey, secret)
  t.unlike(box, secret, 'sealed box is not the plaintext')

  t.alike(alice.unseal(box), secret, 'addressee opens it')
  t.is(eve.unseal(box), null, 'anyone else gets null')

  const laptop = Identity.randomKeyPair()
  const aliceLaptop = new Identity({
    ...alice,
    device: laptop,
    proof: alice.link(laptop.publicKey)
  })
  await aliceLaptop.ready()
  t.is(aliceLaptop.unseal(box), null, 'another device of hers has its own key')
  t.alike(aliceLaptop.unseal(Identity.seal(laptop.publicKey, secret)), secret, 'and its own box')
})

test('unseal: corrupt or truncated boxes return null, never throw', async (t) => {
  const id = new Identity()
  await id.ready()
  const box = Identity.seal(id.device.publicKey, Identity.randomBytes(32))
  box[0] ^= 0xff
  t.is(id.unseal(box), null, 'corrupt box')
  t.is(id.unseal(box.subarray(0, 10)), null, 'truncated box')
  t.is(id.unseal(null), null, 'not a buffer')
})
