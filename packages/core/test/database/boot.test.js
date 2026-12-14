// Upstream-behavior canaries for autobee's fastForward.boot — the API cero
// intends to adopt for recovery. Each probe pins a wiring dimension of the
// dead-writer + passive-holder scenario against plain autobee: full and
// key-only seed heads, cero's corestore-stream + shared-wakeup transport,
// the non-owning wakeup facade, epoch encryption, and the swap-reopen shape.
// A boot head is a trusted hint: a head close by is applied, a far one moved
// onto, so a probe passes once the booter holds the origin's last write.
import test from 'brittle'
import b4a from 'b4a'
import Corestore from 'corestore'
import Autobee from 'autobee'
import ProtomuxWakeup from 'protomux-wakeup'
import crypto from 'hypercore-crypto'
import { EpochAutobee, Keyring } from '../../src/database/encryption.js'
import { Database } from '../../src/database/index.js'
import { Identity } from '../../src/identity/index.js'
import { Network } from '../../src/network/index.js'
import { admit, makePeer, makeStore, makeTestnet, waitFor } from '../helpers/index.js'
import { spec } from '../fixtures/spec/index.js'

const encode = (v) => b4a.from(JSON.stringify(v))

async function apply(nodes, view) {
  for (const node of nodes) {
    const w = view.write()
    w.tryPut(b4a.from('latest'), node.value)
    await w.flush()
  }
}

async function create(t, key, opts = {}) {
  const store = new Corestore(await t.tmp(), { manifestVersion: 2 })
  const auto = new Autobee(store, key || null, { apply, ...opts })
  t.teardown(() => auto.close().catch(() => {}), { order: 5 })
  await auto.ready()
  return auto
}

function connect(a, b) {
  const s1 = a.replicate(true)
  const s2 = b.replicate(false)
  s1.pipe(s2).pipe(s1)
  s1.on('error', () => {})
  s2.on('error', () => {})
  return () => {
    s1.destroy()
    s2.destroy()
  }
}

async function device(t, opts) {
  const { store } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const db = new Database({ store, identity: new Identity(), spec, ...opts })
  t.teardown(() => db.close().catch(() => {}), { order: 4 })
  await db.ready()
  return db
}

const until = (fn, ms = 15000) =>
  new Promise((resolve, reject) => {
    const t0 = Date.now()
    const tick = async () => {
      if (await fn()) return resolve(true)
      if (Date.now() - t0 > ms) return reject(new Error('until timeout'))
      setTimeout(tick, 100)
    }
    tick()
  })

const landed = (c) =>
  until(async () => {
    const node = await c.bee.get(b4a.from('latest'))
    return node !== null && JSON.parse(b4a.toString(node.value)).value === 'v39'
  }, 20000).catch(() => false)

async function scenario(t, label, makeBooter) {
  // origin writes history, passive holder replicates it all, origin dies
  const a = await create(t)
  for (let i = 0; i < 40; i++) await a.append(encode({ value: 'v' + i }))
  const head = { key: a.local.key, length: a.local.length }
  const dbKey = a.key

  const b = await create(t, dbKey)
  const stop = connect(a, b)
  await until(async () => (await b.bee.get(b4a.from('latest'))) !== null)
  stop()
  await a.close()

  const c = await makeBooter(dbKey, head)
  connect(c, b)

  const moved = await landed(c)
  console.log(`[${label}] ${moved ? 'BOOTED' : 'WEDGED'}`)
  return moved
}

// with `conservative` on a boot head stalls the booter, which lands with no boot option at all: left off, as cero leaves it
const boot = (head) => ({ isTrusted: () => true, fastForward: { boot: { head } } })

test('P1: full head {key,length}, dead writer, passive holder', async (t) => {
  const ok = await scenario(t, 'P1 full-head', (dbKey, head) => create(t, dbKey, boot(head)))
  t.ok(ok, 'boots from a passive holder with a real head')
})

test('P2: key-only head (cero shape)', async (t) => {
  const ok = await scenario(t, 'P2 key-only', (dbKey) => create(t, dbKey, boot({ key: dbKey })))
  t.ok(ok, 'boots with a key-only seed head')
})

test('P4: cero transport — corestore streams + shared wakeup both sides', async (t) => {
  const wakeups = []
  const facadeFor = (t) => {
    const shared = new ProtomuxWakeup()
    wakeups.push(shared)
    t.teardown(() => shared.destroy())
    return {
      shared,
      facade: {
        addStream: (s) => shared.addStream(s),
        session: (...a) => shared.session(...a),
        destroy: () => {}
      }
    }
  }
  // origin with its own wakeup wiring (cero-style)
  const wa = facadeFor(t)
  const storeA = new Corestore(await t.tmp(), { manifestVersion: 2 })
  const a = new Autobee(storeA, null, { apply, wakeup: wa.facade })
  t.teardown(() => a.close().catch(() => {}), { order: 5 })
  await a.ready()
  for (let i = 0; i < 40; i++) await a.append(encode({ value: 'v' + i }))
  const head = { key: a.local.key, length: a.local.length }
  const dbKey = a.key

  const wb = facadeFor(t)
  const storeB = new Corestore(await t.tmp(), { manifestVersion: 2 })
  const b = new Autobee(storeB, dbKey, { apply, wakeup: wb.facade })
  t.teardown(() => b.close().catch(() => {}), { order: 5 })
  await b.ready()

  const wire = (s1, s2, sh1, sh2) => {
    s1.pipe(s2).pipe(s1)
    s1.on('error', () => {})
    s2.on('error', () => {})
    sh1.addStream(s1.noiseStream || s1)
    sh2.addStream(s2.noiseStream || s2)
    return () => {
      s1.destroy()
      s2.destroy()
    }
  }

  let s1 = storeA.replicate(true)
  let s2 = storeB.replicate(false)
  const stop = wire(s1, s2, wa.shared, wb.shared)
  await until(async () => (await b.bee.get(b4a.from('latest'))) !== null)
  stop()
  await a.close()

  const wc = facadeFor(t)
  const storeC = new Corestore(await t.tmp(), { manifestVersion: 2 })
  const c = new Autobee(storeC, dbKey, { apply, ...boot(head), wakeup: wc.facade })
  t.teardown(() => c.close().catch(() => {}), { order: 5 })
  await c.ready()

  s1 = storeC.replicate(true)
  s2 = storeB.replicate(false)
  wire(s1, s2, wc.shared, wb.shared)

  const moved = await landed(c)
  console.log(`[P4 cero-transport] ${moved ? 'BOOTED' : 'WEDGED'}`)
  t.ok(moved, 'boots over corestore streams with shared wakeups')
})

test('P3: full head + cero-style wakeup facade', async (t) => {
  const shared = new ProtomuxWakeup()
  t.teardown(() => shared.destroy())
  const facade = {
    addStream: (s) => shared.addStream(s),
    session: (...a) => shared.session(...a),
    destroy: () => {}
  }
  const ok = await scenario(t, 'P3 facade', (dbKey, head) =>
    create(t, dbKey, { ...boot(head), wakeup: facade })
  )
  t.ok(ok, 'boots with the non-owning wakeup facade')
})

test('P5: EpochAutobee + encryptionKey (epoch 0, no rotation)', async (t) => {
  const encryptionKey = crypto.randomBytes(32)
  const mk = async (key, extra = {}) => {
    const store = new Corestore(await t.tmp(), { manifestVersion: 2 })
    const auto = new EpochAutobee(store, key || null, {
      apply,
      encryptionKey,
      keyring: new Keyring(),
      optimistic: true,
      ...extra
    })
    t.teardown(() => auto.close().catch(() => {}), { order: 5 })
    await auto.ready()
    return auto
  }
  const a = await mk(null)
  for (let i = 0; i < 40; i++) await a.append(encode({ value: 'v' + i }))
  const head = { key: a.local.key, length: a.local.length }
  const b = await mk(a.key)
  const stop = connect(a, b)
  await until(async () => (await b.bee.get(b4a.from('latest'))) !== null)
  stop()
  const dbKey = a.key
  await a.close()

  const c = await mk(dbKey, boot(head))
  connect(c, b)
  const moved = await landed(c)
  console.log(`[P5 epoch-encrypted] ${moved ? 'BOOTED' : 'WEDGED'}`)
  t.ok(moved, 'boots with cero epoch encryption at epoch 0')
})

test('P6: boot opts on a swap-reopen (prior bee on same store, cero recovery shape)', async (t) => {
  const encryptionKey = crypto.randomBytes(32)
  const mkStore = async () => new Corestore(await t.tmp(), { manifestVersion: 2 })
  const mk = async (store, key, extra = {}) => {
    const auto = new EpochAutobee(store.namespace('cero'), key || null, {
      apply,
      encryptionKey,
      keyring: new Keyring(),
      optimistic: true,
      ...extra
    })
    await auto.ready()
    return auto
  }
  const storeA = await mkStore()
  const identityKP = crypto.keyPair()
  const a = await mk(storeA, null, { keyPair: identityKP })
  t.teardown(() => a.close().catch(() => {}), { order: 5 })
  for (let i = 0; i < 40; i++) await a.append(encode({ value: 'v' + i }))
  const head = { key: a.local.key, length: a.local.length }
  const dbKey = a.key

  const storeB = await mkStore()
  const b = await mk(storeB, dbKey)
  t.teardown(() => b.close().catch(() => {}), { order: 5 })
  const stop = connect(a, b)
  await until(async () => (await b.bee.get(b4a.from('latest'))) !== null)
  stop()
  await a.close()

  // recovering device: first open with the SAME identity keypair (genesis
  // shape), close, reopen with a fresh device keypair + boot opts — the swap
  const storeC = await mkStore()
  const first = await mk(storeC, dbKey, { keyPair: identityKP })
  await first.close()
  const deviceKP = crypto.keyPair()
  const c = await mk(storeC, dbKey, { keyPair: deviceKP, ...boot(head) })
  t.teardown(() => c.close().catch(() => {}), { order: 5 })
  connect(c, b)
  const moved = await landed(c)
  console.log(`[P6 swap-reopen] ${moved ? 'BOOTED' : 'WEDGED'}`)
  t.ok(moved, 'boot opts work on a reopened store with a new keyPair')
})

// no peer hints a device's own writer, and its view trusts no writer it has not added
test('own: a writer its view has not added applies what was written straight to its core', async (t) => {
  const encryptionKey = crypto.randomBytes(32)
  const mk = async (store, key, extra = {}) => {
    const auto = new EpochAutobee(store, key, {
      apply,
      encryptionKey,
      keyring: new Keyring(),
      optimistic: true,
      isTrusted: () => false,
      ...extra
    })
    t.teardown(() => auto.close().catch(() => {}), { order: 5 })
    await auto.ready()
    return auto
  }
  const a = await mk(new Corestore(await t.tmp(), { manifestVersion: 2 }), null)
  await a.append(encode({ value: 'invite' }))

  const store = new Corestore(await t.tmp(), { manifestVersion: 2 })
  const keyPair = crypto.keyPair()
  const core = store.get({
    keyPair,
    manifest: { version: store.manifestVersion, signers: [{ publicKey: keyPair.publicKey }] }
  })
  await core.ready()
  for (const value of ['join', 'join again']) {
    await core.append(Autobee.encodeValue(encode({ value }), { optimistic: true, encrypted: true }))
  }

  const b = await mk(store, a.key, { keyPair })
  t.alike(b.local.key, core.key, 'the bee writes the same core')
  connect(a, b)
  await b.append(encode({ value: 'claim' }), { optimistic: true })
  const latest = async (auto) => {
    const node = await auto.bee.get(b4a.from('latest'))
    return node && JSON.parse(b4a.toString(node.value)).value
  }
  const applied = await until(async () => (await latest(b)) === 'claim', 10000).catch(() => false)
  t.ok(applied, 'its own view applies both, and what it appends after')
})

test('hold: a pass that holds a room stops once its bee was swapped, as a view applied again swaps it', async (t) => {
  const { store } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const db = new Database({
    store,
    identity: new Identity(),
    spec,
    encryptionKey: Identity.randomBytes(32),
    keyPair: Identity.randomKeyPair()
  })
  t.teardown(() => db.close().catch(() => {}), { order: 4 })
  await db.ready()
  await db.bootstrap({ name: 'a' })

  const { bee } = db
  const list = bee.system.list.bind(bee.system)
  bee.system.list = async function* () {
    for await (const writer of list()) {
      // the bee that takes its place is not ready yet
      db._replica.bee = { local: null }
      yield writer
    }
  }
  const held = await db._replica._holdRoom().then(
    () => true,
    (err) => err
  )
  db._replica.bee = bee
  t.is(held, true, 'no writer of the old bee is held against the new one')
})

test('mirrors: a new room offers each local key once and only when requested', async (t) => {
  const { bee } = await device(t, { encryptionKey: Identity.randomBytes(32) })
  const opts = Object.freeze({ all: true, local: true })
  const { writers, views } = await bee.cores(opts)
  const local = new Set(bee.views().map(({ key }) => b4a.toHex(key)))
  t.alike(writers, [bee.key], 'the first writer is also the bootstrap')
  t.alike(
    views.map((key) => b4a.toHex(key)),
    [...local],
    'both views before the first write'
  )
  t.alike((await bee.cores({ all: true, local: false })).views, [], 'remote views only')
  t.alike((await bee.cores({ local: true })).views, [], 'ordinary lookups still need a head')
})

// autobee pins the views of the head a device vouches for: every member would hold the admin's view
test("hold: a member holds no view of the admin's for the head it vouches for", async (t) => {
  const admin = await device(t, { encryptionKey: Identity.randomBytes(32) })
  await admin.bootstrap({ name: 'admin' })
  const member = await device(t, { key: admin.key, encryptionKey: admin.encryptionKey })
  connect(admin.bee, member.bee)
  await admit(admin, member)
  await waitFor(() => member.writable)
  const { data } = await admin.put('messages', { text: 'hello' })
  await waitFor(async () => (await member.get('messages', data.id)).data)
  const { views } = await member.bee.cores({ all: true })
  const hers = admin.bee.views().map(({ key }) => b4a.toHex(key))
  t.absent(
    views.some((key) => hers.includes(b4a.toHex(key))),
    "the member holds no view core of the admin's"
  )
})

test('open: a failed open closes its bee, and a retry opens', async (t) => {
  const { store } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const identity = new Identity()
  await identity.ready()
  const opts = {
    store,
    identity,
    spec,
    encryptionKey: Identity.randomBytes(32),
    keyPair: Identity.randomKeyPair()
  }
  const first = new Database(opts)
  await first.ready()
  await first.bootstrap({ name: 'a' })
  await first.put('messages', { text: 'one' })
  const key = first.key
  await first.close()

  const failing = new Database({ ...opts, key })
  failing.rotation.hydrate = async () => {
    throw new Error('disk')
  }
  await t.exception(failing.ready(), /disk/)
  t.ok(!failing.bee || failing.bee.closed, 'the failed open left no bee running')

  const retry = new Database({ ...opts, key })
  t.teardown(() => retry.close().catch(() => {}), { order: 4 })
  let timer = null
  const bound = new Promise((resolve) => {
    timer = setTimeout(() => resolve('timeout'), 15000)
  })
  const opened = await Promise.race([retry.ready().then(() => 'opened'), bound])
  clearTimeout(timer)
  t.is(opened, 'opened', 'a retry in the same process opens')
  if (opened === 'opened') t.is((await retry.get('messages')).data.length, 1, 'with its rows')
})

test('landing: what the update hook reads of a view a peer hands over is on the device before it lands', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await makePeer(t, testnet)
  await a.db.bootstrap({ name: 'a' })
  for (let i = 0; i < 40; i++) await a.db.put('messages', { text: 'm' + i })

  const { store } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const network = new Network({ bootstrap: testnet.bootstrap, store })
  await network.ready()
  const discovery = network.join(a.topic)
  await discovery.flush()
  const b = new Database({
    store,
    identity: new Identity(),
    network,
    spec,
    key: a.db.key,
    encryptionKey: a.db.encryptionKey,
    onerror: () => {}
  })
  t.teardown(
    async () => {
      await b.close().catch(() => {})
      await discovery.destroy().catch(() => {})
      await network.close().catch(() => {})
    },
    { order: 4 }
  )

  // every view the version is read off, in order
  const read = []
  let dispatcher = null
  Object.defineProperty(b, 'dispatcher', {
    configurable: true,
    get: () => dispatcher,
    set(made) {
      const { version } = made
      made.version = (view) => {
        read.push(view)
        return version(view)
      }
      dispatcher = made
    }
  })

  // the peer leaves as her view lands: from here no block reaches this device
  let landed = null
  let warmed = null
  const update = b._replica._update
  b._replica._update = async function (view) {
    if (landed || !(this.bee.flushes > 0)) return update.call(this, view)
    let done = null
    landed = new Promise((resolve) => (done = resolve))
    warmed = read.some((seen) => seen !== view)
    await a.db.close()
    await a.network.close()
    await update.call(this, view)
    done('landed')
  }
  b.ready().catch(() => {})
  await until(() => landed, 20000)
  t.ok(warmed, 'the version was read off the view as it was handed over, before it landed')

  let timer = null
  const bound = new Promise((resolve) => {
    timer = setTimeout(() => resolve('wedged'), 10000)
  })
  const how = await Promise.race([landed, bound])
  clearTimeout(timer)
  t.is(how, 'landed', 'the landing reads nothing the peer still had to send')
})

// an untrusted device tracks a bounded number of writers: one that cannot track the admin's hears of
// her head from another member's log
test("landing: a device that cannot track the admin's writer catches up from the head another member vouches for", async (t) => {
  const has = async (db, row) => !!(await db.get('messages', row.id)).data
  const admin = await device(t, { encryptionKey: Identity.randomBytes(32) })
  await admin.bootstrap({ name: 'admin' })
  const room = { key: admin.key, encryptionKey: admin.encryptionKey }
  const member = await device(t, room)
  const capped = await device(t, room)
  connect(admin.bee, member.bee)
  connect(admin.bee, capped.bee)
  connect(member.bee, capped.bee)
  for (const db of [member, capped]) {
    await admit(admin, db)
    await waitFor(() => db.writable)
  }

  // the member wrote last: on the capped device the admin's writer is idle, and let go
  const { data: hello } = await member.put('messages', { text: 'hello' })
  await waitFor(() => has(capped, hello))
  await waitFor(() => capped.bee.writers.get(admin.writerKey) === null)
  const { writers } = capped.bee
  t.is(writers.maxUntrustedWriters, 128, 'an untrusted device tracks a bounded number of writers')
  writers.maxUntrustedWriters = writers.size

  let last = null
  for (let i = 0; i < 40; i++) last = (await admin.put('messages', { text: 'm' + i })).data
  await waitFor(() => has(member, last))
  await member.put('messages', { text: 'seen' })
  await waitFor(() => has(capped, last))
  t.pass("it holds the admin's latest write")
})

// an admin's device that only acks applied the owner's write last: naming the owner would send a
// device that tracks the admin alone to a head nobody serves
test('landing: a device that tracks an admin lands on her head once the owner who wrote last is gone', async (t) => {
  const has = async (db, row) => !!(await db.get('messages', row.id)).data
  const owner = await device(t, { encryptionKey: Identity.randomBytes(32) })
  await owner.bootstrap({ name: 'owner' })
  const room = { key: owner.key, encryptionKey: owner.encryptionKey }
  const admin = await device(t, room)
  const member = await device(t, room)
  const late = await device(t, room)
  const all = [owner, admin, member, late]
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) connect(all[i].bee, all[j].bee)
  }
  await admit(owner, admin, 'admin')
  await waitFor(() => admin.writable)
  for (const db of [member, late]) {
    await admit(owner, db)
    await waitFor(() => db.writable)
  }

  const { data: hers } = await owner.put('messages', { text: 'owner' })
  for (const db of [admin, member, late]) await waitFor(() => has(db, hers))
  await owner.close()

  admin.bee.setAcking(true, { threshold: 1 })
  const { data: hello } = await member.put('messages', { text: 'hello' })
  await waitFor(() => has(late, hello))
  await waitFor(() => late.bee.writers.get(member.writerKey) === null)
  t.ok(late.bee.writers.get(admin.writerKey), "it tracks the admin's writer")
  late.bee.writers.maxUntrustedWriters = late.bee.writers.size

  let last = null
  for (let i = 0; i < 40; i++) last = (await member.put('messages', { text: 'm' + i })).data
  await waitFor(() => has(admin, last))
  await t.execution(
    waitFor(() => has(late, last)),
    "it holds the member's last write, through the admin"
  )
})

test('open: writer failures reach the caller, release every session and allow a retry', async (t) => {
  const { store } = await makeStore(t)
  const original = new Database({
    store,
    identity: new Identity(),
    spec,
    encryptionKey: Identity.randomBytes(32)
  })
  const { namespace } = store
  const before = store.corestores.size
  await original.ready()
  await original.bootstrap({ name: 'original' })
  await original.put('messages', { id: 'one', text: 'before' })
  const { identity, key, keyPair, encryptionKey } = original
  await original.close()

  const options = { store, identity, spec, encryptionKey, key, keyPair }
  for (const step of ['get', 'ready', 'autobee', 'hydrate']) {
    const failure = new Error(step + ' failed')
    const db = new Database(options)
    const fail = () => {
      throw failure
    }
    if (step === 'hydrate') db.rotation.hydrate = fail
    else {
      let opened = 0
      store.namespace = function (...args) {
        const session = namespace.apply(this, args)
        if (step === 'autobee') {
          if (++opened === 2) session.session = fail
        } else session.get = step === 'get' ? fail : () => ({ ready: async () => fail() })
        return session
      }
    }
    try {
      t.is(await db.ready().catch((err) => err), failure, step + ' keeps its original error')
      t.is(db.bee, null)
      t.is(store.corestores.size, before, step + ' leaves no store session behind')
    } finally {
      store.namespace = namespace
      await db.close().catch(() => {})
    }
  }

  const next = new Database(options)
  t.teardown(() => next.close(), { order: 5 })
  await next.ready()
  t.is((await next.get('messages', 'one')).data.text, 'before')
  await next.put('messages', { id: 'two', text: 'after' })
  t.is((await next.get('messages', 'two')).data.text, 'after')
  await next.close()
  t.is(store.corestores.size, before, 'the retry also released its sessions')
})

test('open: reusing input buffers cannot change a room, writer or epoch', async (t) => {
  const { store } = await makeStore(t)
  const identity = new Identity()
  const encryptionKey = Identity.randomBytes(32)
  const keyPair = Identity.randomKeyPair()
  const first = new Database({ store, identity, spec, encryptionKey, keyPair })
  await first.ready()
  await first.bootstrap({ name: 'original' })
  await first.put('messages', { id: 'one', text: 'still here' })
  const { key, writerKey } = first
  await first.close()

  const options = {
    store,
    identity,
    spec,
    key: b4a.from(key),
    encryptionKey: b4a.from(encryptionKey),
    keyPair: {
      ...keyPair,
      publicKey: b4a.from(keyPair.publicKey),
      secretKey: b4a.from(keyPair.secretKey)
    },
    epochs: [{ stamp: 7, epoch: 1, entropy: b4a.alloc(32, 42) }]
  }
  const db = new Database(options)
  t.teardown(() => db.close().catch(() => {}), { order: 4 })
  options.key.fill(0)
  options.encryptionKey.fill(0)
  options.keyPair.publicKey.fill(0)
  options.keyPair.secretKey.fill(0)
  options.epochs[0].entropy.fill(0)
  t.ok(b4a.equals(db.key, key), 'room key')
  t.ok(b4a.equals(db.encryptionKey, encryptionKey), 'encryption key')
  t.ok(b4a.equals(db.keyPair.publicKey, keyPair.publicKey), 'writer public key')
  t.ok(b4a.equals(db.keyPair.secretKey, keyPair.secretKey), 'writer secret key')
  t.alike(db.keyring.entropy(7), b4a.alloc(32, 42))
  await db.ready()
  t.alike(db.writerKey, writerKey)
  t.is((await db.get('messages', 'one')).data.text, 'still here')
  await db.set('messages', { id: 'one', text: 'edited' })
  t.is((await db.get('messages', 'one')).data.text, 'edited')
})
