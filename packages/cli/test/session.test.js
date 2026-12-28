import test from 'brittle'

import { App } from '../src/app.js'
import { read } from '../src/files.js'
import { Project } from '../src/project.js'
import { Session } from '../src/session.js'
import {
  makeApp,
  makePear,
  makeProject,
  makeRooms,
  makeRoom,
  makeSession,
  makeTestnet,
  reach,
  toLink,
  waitFor
} from './helpers/index.js'

async function makeSessions(t) {
  const pear = makePear()
  const { rooms } = await makeRooms(t, 'bob', 'carol')
  const project = await makeProject(t, pear)
  const sessions = []
  for (const [i, room] of rooms.entries()) {
    sessions.push(await makeSession(t, { room, project: i === 0 ? project : null, pear }))
  }
  return { pear, sessions }
}

async function makeRelease(t) {
  const { pear, sessions } = await makeSessions(t)
  const [alice] = sessions
  for (const [i, session] of sessions.entries()) {
    session.keys = { key: `key${i}` }
    await session.room.addKey(session.key)
  }
  await waitFor(() => alice.room.keys.length === 3)
  await alice.setup(
    alice.room.keys.map(({ key }) => key),
    2
  )
  makeApp(alice.project.dir, 'darwin-arm64')
  await alice.upload()
  await alice.request()
  for (const session of sessions) await reach(session, 'sign')
  return { pear, sessions }
}

test('session: enter sets up an app that has no signers yet', async (t) => {
  const { sessions } = await makeSessions(t)
  const [session] = sessions
  session.keys = { key: 'key0' }
  await session.room.addKey(session.key)
  await reach(session, 'setup')
  const app = new App({ session })
  session.project.build = async () => makeApp(session.project.dir, 'darwin-arm64')
  const enter = { type: 'key', is: (...names) => names.includes('enter') }
  app.update(enter)
  const cmd = app.update(enter)[1]
  app.update(await cmd())
  t.is(app.error, '')
  t.is(session.step, 'request')
})

test('session: an owner and two guests release an app', async (t) => {
  const { sessions } = await makeSessions(t)
  const [alice, bob, carol] = sessions
  for (const session of sessions) t.is(session.step, 'key')

  for (const [i, session] of sessions.entries()) {
    session.keys = { key: `key${i}` }
    await session.room.addKey(session.key)
    await reach(session, 'setup')
  }
  await waitFor(() => alice.room.keys.length === 3)

  await alice.setup(
    alice.room.keys.map(({ key }) => key),
    2
  )
  t.is(alice.step, 'build')
  for (const guest of [bob, carol]) await reach(guest, 'live')
  t.ok(bob.signer && carol.signer)
  t.is(bob.signing.link, alice.signing.link)

  const app = new App({ session: alice, keys: alice.keys })
  app.busy = 'Building'
  t.ok(app.view().includes('○'))
  t.is(app.view().split('Building').length, 2)

  makeApp(alice.project.dir, 'darwin-arm64')
  await alice.upload()
  t.is(alice.step, 'request')
  await reach(bob, 'request')
  t.alike(bob.status, { text: 'copying', pending: true })

  await alice.request()
  for (const session of sessions) await reach(session, 'sign')

  t.ok(bob.status.mine)
  for (const guest of [bob, carol]) {
    await guest.check()
    await guest.sign(`${guest.release.request}by${guest.key}`)
    t.ok(guest.signed)
    if (guest === bob) t.is(bob.status.text, '1/2 signed')
  }
  for (const guest of [bob, carol]) await reach(guest, 'publish')
  await waitFor(() => alice.sync().then(() => alice.signatures.length === 2))
  t.is(alice.step, 'sign', 'who has not signed signs first')
  t.is(alice.status.text, 'sign now')
  await t.exception(alice.publish(), /Sign it before/)
  await alice.sign(`${alice.release.request}by${alice.key}`)
  t.is(alice.step, 'publish')
  t.is(alice.status.text, 'publish now')

  await alice.publish()
  t.is(alice.step, 'live')
  t.is(alice.live.version, '1.0.0')
  for (const guest of [bob, carol]) await reach(guest, 'live')
  t.ok(bob.release.live)
  t.absent(alice.status.pending || bob.status.pending)
})

test('sync: counts a signature that arrives while another is checked', async (t) => {
  const { pear, sessions } = await makeRelease(t)
  const [alice, bob, carol] = sessions
  const { release } = alice
  const [first, second] = [bob, carol].map(({ key }) => `${release.request}by${key}`)
  const { promise: checking, resolve: started } = Promise.withResolvers()
  const { promise: held, resolve: go } = Promise.withResolvers()
  alice.signing.pear = async (command, args) => {
    if (command === 'multisig verify') {
      started()
      await held
    }
    return pear(command, args)
  }
  await bob.room.sign(release, first)
  await waitFor(() => alice.room.signatures(release).length === 1)
  const running = alice.sync()
  await checking
  await carol.room.sign(release, second)
  await waitFor(() => alice.room.signatures(release).length === 2)
  alice.sync()
  go()
  await running
  t.is(alice.signatures.length, 2)
})

test('ready: opens at once while the signatures are still being checked', async (t) => {
  const { pear, sessions } = await makeRelease(t)
  const [alice, bob] = sessions
  await reach(bob, 'sign')
  await bob.sign(`${bob.release.request}by${bob.key}`)
  await waitFor(() => alice.room.signatures(alice.release).length === 1)
  let answer = null
  const slow = new Promise((resolve) => (answer = resolve))
  const later = new Session({
    room: alice.room,
    pear: async (command, args) => {
      if (command === 'multisig verify') await slow
      return pear(command, args)
    },
    seeds: alice.seeds,
    dir: alice.dir
  })
  await later.ready()
  t.ok(later.checking)
  t.is(later.status.text, 'checking')
  t.is(later.signatures.length, 0)
  answer()
  await later.loading
  t.absent(later.checking)
  t.is(later.signatures.length, 1)
})

test('sync: tries a signature again when pear could not check it', async (t) => {
  const { pear, sessions } = await makeRelease(t)
  const [alice, bob] = sessions
  await bob.room.sign(bob.release, `${bob.release.request}by${bob.key}`)
  await waitFor(() => alice.room.signatures(alice.release).length === 1)
  alice.signing.pear = async () => {
    throw new Error('offline')
  }
  await alice.sync()
  t.is(alice.signatures.length, 0)
  t.ok(alice.unchecked)
  alice.signing.pear = pear
  await alice.sync()
  t.is(alice.signatures.length, 1)
  t.absent(alice.unchecked)
})

test('sign: a release replaced while it is checked is never signed', async (t) => {
  const { pear, sessions } = await makeRelease(t)
  const [alice, bob] = sessions
  const { release } = bob
  bob.signing.pear = async (command, args) => {
    const result = await pear(command, args)
    if (bob.release.source !== release.source) return result
    await alice.upload()
    await waitFor(() => bob.release.source !== release.source)
    return result
  }
  await bob.sign(`${release.request}by${bob.key}`).catch(() => {})
  t.is(bob.room.signatures(bob.release).length, 0)
})

test('setup: works again after it stopped halfway', async (t) => {
  const { pear, sessions } = await makeSessions(t)
  const [alice] = sessions
  await alice.room.addKey('key0')
  await waitFor(() => alice.room.keys.length === 1)
  const link = pear.commands['multisig link']
  pear.commands['multisig link'] = () => {
    throw new Error('offline')
  }
  await t.exception(
    alice.setup(
      alice.room.keys.map(({ key }) => key),
      1
    ),
    /offline/
  )
  await alice.sync().catch(() => {})
  pear.commands['multisig link'] = link
  await t.execution(
    alice.setup(
      alice.room.keys.map(({ key }) => key),
      1
    )
  )
  t.is(alice.step, 'build')
  t.is(alice.project.pkg.upgrade, alice.signing.link)
})

test('owner: a member with the project folder is not the owner', async (t) => {
  const { pear, sessions } = await makeRelease(t)
  const [alice, bob] = sessions
  const session = await makeSession(t, { room: bob.room, project: alice.project, pear })
  t.is(session.owner, false)
  t.is(session.step, 'sign')
  t.is(alice.owner, true)
})

async function makeLive(t) {
  const { pear, sessions } = await makeRelease(t)
  await release(sessions)
  return { pear, sessions, alice: sessions[0], bob: sessions[1], carol: sessions[2] }
}

async function release(sessions) {
  const [alice] = sessions
  const { publicKeys, quorum } = alice.room.config
  for (const session of sessions.filter(({ key }) => publicKeys.includes(key)).slice(0, quorum)) {
    await reach(session, 'sign')
    await session.check()
    await session.sign(`${session.release.request}by${session.key}`)
  }
  await reach(alice, 'publish')
  await alice.publish()
  for (const session of sessions) {
    await waitFor(() => session.sync().then(() => session.live?.version === alice.live.version))
  }
}

async function upload(alice) {
  makeApp(alice.project.dir, 'darwin-arm64')
  await alice.upload()
  await alice.request()
}

test('signers: a last release on the old link moves the app to the new one', async (t) => {
  const { pear, sessions, alice, bob } = await makeLive(t)
  const old = alice.signing.link
  await alice.setup(['key0', 'key1'], 1)
  t.is(alice.step, 'build')
  t.is(alice.signing.link, old)
  await upload(alice)
  await release(sessions)
  const { dst, upgrade, signed } = pear.commits.at(-1)
  t.is(dst, old, 'published on the old link')
  t.is(signed, 2, 'signed by the old signers')
  t.is(alice.signing.link, upgrade, 'the app and the room follow the new link')
  t.not(upgrade, old)
  await waitFor(() => bob.sync().then(() => bob.signing.link === upgrade))
  t.alike(bob.room.config.previous, [old], 'the old link stays online')

  alice.project.raise('1.0.2')
  await alice.sync()
  await upload(alice)
  await release(sessions)
  t.alike(pear.commits.at(-1), { version: '1.0.2', signed: 1, quorum: 1, dst: upgrade, upgrade })
})

test('signers: finishes the move after it stopped right after publishing', async (t) => {
  const { pear, sessions, alice } = await makeLive(t)
  await alice.setup(['key0'], 1)
  await upload(alice)
  const { settle } = alice
  alice.settle = async () => {}
  await release(sessions)
  const { upgrade } = pear.commits.at(-1)
  t.not(alice.signing.link, upgrade)
  alice.settle = settle
  await alice.ready()
  await alice.loading
  await waitFor(() => alice.signing.link === upgrade)
  t.is(read(alice.project.file).cero.next, undefined)
})

test('signers: a release started while the move finishes waits for it', async (t) => {
  const { sessions, alice } = await makeLive(t)
  await alice.setup(['key0', 'key1'], 1)
  await upload(alice)
  const { settle } = alice
  const { next } = alice
  alice.settle = async () => {}
  await release(sessions)
  alice.settle = settle
  const { room } = alice
  const setConfig = room.setConfig
  room.setConfig = async (config) => {
    await new Promise((resolve) => setTimeout(resolve, 200))
    return setConfig.call(room, config)
  }
  const moving = alice.settle()
  await waitFor(() => !alice.project.moving)
  alice.project.raise('1.0.2')
  await t.execution(upload(alice))
  t.is(alice.signing.link, next)
  await moving
})

test('signers: choosing the same ones again cancels the move', async (t) => {
  const { alice } = await makeLive(t)
  const before = alice.project.pkg.upgrade
  await alice.setup(['key0'], 1)
  t.not(alice.project.pkg.upgrade, before)
  await alice.setup(['key2', 'key1', 'key0'], 2)
  t.is(alice.project.pkg.upgrade, before)
  t.is(alice.next, null)
})

test('check: a release that moves the app to an unknown link is refused', async (t) => {
  const { pear, alice, bob } = await makeLive(t)
  alice.project.raise('1.0.1')
  await alice.sync()
  await upload(alice)
  await waitFor(() => bob.release.version === '1.0.1' && bob.release.request)
  await t.execution(bob.check())
  const info = pear.commands.info
  pear.commands.info = (args) => {
    const app = info(args).info
    return app ? { info: { ...app, upgrade: toLink('mallory') } } : {}
  }
  await t.exception(bob.check(), /unknown link/)
})

test('take over: another computer releases with the same link and signers', async (t) => {
  const { pear, sessions, alice, bob } = await makeLive(t)
  const testnet = await makeTestnet(t)
  const { dir } = alice.project
  const project = new Project({ dir, home: await t.tmp(), pear })
  const room = await makeRoom(t, testnet, 'spare')
  await room.create('Chat')
  const spare = await makeSession(t, { room, project, pear, key: 'key0' })
  t.is(spare.signing.link, alice.signing.link)
  await waitFor(() => spare.live?.version === '1.0.0')
  const again = await makeRoom(t, testnet, 'bob')
  await again.join(await room.invite())
  const guest = await makeSession(t, { room: again, pear, key: bob.key })
  t.ok(guest.signer, 'the same key signs in the new room')
  project.raise('1.0.1')
  await spare.sync()
  await upload(spare)
  await waitFor(() => guest.release?.version === '1.0.1' && guest.release.request)
  await release([spare, guest])
  t.is(pear.commits.at(-1).version, '1.0.1')
  t.is(pear.commits.at(-1).dst, alice.signing.link)
  t.is(sessions.length, 3)
})

test('upload: a computer with an old pear.json cannot undo a move', async (t) => {
  const { sessions, alice } = await makeLive(t)
  const { multisig } = alice.project
  const { upgrade } = alice.project.pkg
  await alice.setup(['key0'], 1)
  await upload(alice)
  await release(sessions)
  alice.project.save({ multisig, upgrade, cero: {} })
  alice.project.raise('1.0.2')
  await alice.sync()
  makeApp(alice.project.dir, 'darwin-arm64')
  await t.exception(alice.upload(), /moved to other signers/)
})

test('keys: one key in two places is one signer', async (t) => {
  const { sessions } = await makeSessions(t)
  const [alice, bob, carol] = sessions
  await alice.room.addKey('key0')
  await bob.room.addKey('same')
  await carol.room.addKey('same')
  await waitFor(() => alice.room.data.keys.length === 3)
  const keys = alice.room.keys.map(({ key }) => key)
  t.alike(keys.toSorted(), ['key0', 'same', 'same'])
  await t.exception(alice.setup(keys, 3), /Choose from 1 to 2/)
  await alice.setup(keys, 2)
  t.alike(alice.room.config.publicKeys, ['key0', 'same'])
  t.ok(bob.room.has('same') && carol.room.has('same'))
})

test('live: a computer with an older version offers the next one', async (t) => {
  const { pear, alice } = await makeLive(t)
  pear.publish(alice.signing.link, '1.2.0')
  await alice.settle()
  t.is(alice.step, 'live')
  t.is(alice.project.next(alice.live.version), '1.2.1')
})

test('check: refuses when who signs changed after it was shown', async (t) => {
  const { alice, bob } = await makeLive(t)
  alice.project.raise('1.0.1')
  await alice.sync()
  await upload(alice)
  await waitFor(() => bob.release.version === '1.0.1' && bob.release.request)
  const { release, shown } = bob
  const next = { publicKeys: ['mallory'], namespace: 'chat', quorum: 1 }
  await alice.room.setConfig({ next })
  await waitFor(() => bob.room.config.next)
  await t.exception(bob.check(release, shown), /just changed/)
  bob.opened = ''
  await t.exception(bob.check(), /just changed/)
})

test('config: signers that are not keys are ignored', async (t) => {
  const { sessions } = await makeSessions(t)
  const [alice] = sessions
  for (const publicKeys of [['\x1b[2J'], 'abc', [{}], []]) {
    await alice.room.setConfig({ publicKeys, namespace: 'chat', quorum: 1 })
    t.is(alice.room.config, null)
  }
})

test('status: the owner sees how many members are missing', async (t) => {
  const { sessions } = await makeSessions(t)
  const [alice, bob, carol] = sessions
  alice.keys = { key: 'key0' }
  await alice.room.addKey('key0')
  await waitFor(() => alice.room.others.length === 2)
  t.is(alice.status.text, '')
  await alice.room.remove(carol.room.me.id)
  t.is(alice.status.text, 'needs 1 more member')
  await alice.room.remove(bob.room.me.id)
  t.is(alice.status.text, 'needs 2 more members')
})

test('publish: any signer can, and everyone sees it', async (t) => {
  const { pear, sessions } = await makeRelease(t)
  const [alice, bob, carol] = sessions
  for (const guest of [bob, carol]) await guest.sign(`${guest.release.request}by${guest.key}`)
  for (const guest of [bob, carol]) await reach(guest, 'publish')
  await bob.publish()
  t.is(pear.commits.length, 1)
  t.is(bob.step, 'live')
  for (const session of [alice, carol]) await reach(session, 'live')
  t.is(carol.live.version, '1.0.0')
  const { source } = bob.release
  await waitFor(() => bob.room.latest.live)
  t.is(bob.room.latest.source, source)
  await alice.publish()
  t.is(pear.commits.length, 1)
})

test('publish: saying it is live does not make it so', async (t) => {
  const { sessions } = await makeRelease(t)
  const [alice, bob] = sessions
  await bob.room.announce(bob.release)
  await waitFor(() => alice.room.announced(alice.release))
  for (const session of [alice, bob]) {
    await session.sync()
    t.is(session.step, 'sign')
    clearTimeout(session.retry)
  }
  t.absent(alice.room.latest.live)
})

test('publish: two at the same time is fine', async (t) => {
  const { pear, sessions } = await makeRelease(t)
  const [alice, bob, carol] = sessions
  for (const guest of sessions) await guest.sign(`${guest.release.request}by${guest.key}`)
  for (const session of sessions) await reach(session, 'publish')
  const commit = pear.commands['multisig commit']
  bob.signing.pear = async (command, args) => {
    if (command === 'multisig commit') {
      commit(args)
      throw new Error('Already published')
    }
    return pear(command, args)
  }
  await Promise.all([alice.publish(), bob.publish()])
  for (const session of sessions) await reach(session, 'live')
})
