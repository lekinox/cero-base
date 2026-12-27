import test from 'brittle'
import process from 'bare-process'
import { cero } from '@cero-base/cero'

import { compare } from '../src/pear.js'
import {
  makeApp,
  makePear,
  makeProject,
  makeRoom,
  makeSession,
  makeTestnet,
  reach,
  waitFor
} from './helpers/index.js'

const SEED = Number(process.env.CHAOS_SEED) || Date.now() % 1e6
const ROUNDS = Number(process.env.CHAOS_ROUNDS) || 100
const HOST = 'darwin-arm64'
const QUORUM = 2

test(`chaos: CHAOS_SEED=${SEED} CHAOS_ROUNDS=${ROUNDS}`, { timeout: 0 }, async (t) => {
  const random = makeRandom(SEED)
  const world = {
    t,
    random,
    noise: 0,
    pear: makePear(),
    configs: new Set(),
    testnet: await makeTestnet(t)
  }
  const people = await start(world)

  world.noise = 0.2
  for (let round = 1; round <= ROUNDS; round++) {
    if (round === Math.ceil(ROUNDS / 3)) people.push(await join(world, people[0], 'dave'))
    const busy = people.filter(() => random() < 0.5)
    const steps = busy.map((person) => [person, pick(random, actions(person))])
    const label = steps.map(([{ name }, { name: action }]) => `${name} ${action}`).join(', ')
    const results = await Promise.allSettled(steps.map(([person, act]) => act(person, world)))
    const broken = results.filter(({ reason }) => reason instanceof TypeError)
    const problems = [...broken.map(({ reason }) => reason.stack), ...(await check(world, people))]
    t.alike(problems, [], `${round}: ${label || 'nobody'}`)
  }

  world.noise = 0
  for (const person of people) if (!person.room) await open(world, person)
  await agree(world, people)
  const { commits } = world.pear
  t.comment(`${commits.length} releases, ${new Set(commits.map(({ dst }) => dst)).size} links`)

  const [alice] = people
  await complete(world, people)
  const [gone] = alice.room.config.publicKeys
  await alice.session.setup(
    keysOf(alice).filter((key) => key !== gone),
    QUORUM
  )
  const { next } = alice.session
  await complete(world, people)
  await waitFor(() => alice.session.signing.link === next)
  t.pass('moved')
  await complete(world, people)
  t.alike(await check(world, people), [])
  t.is(world.pear.commits.at(-1).dst, next)
})

async function complete(world, people) {
  const [alice] = people
  await upload(alice, world)
  await request(alice)
  const { version, request: code } = alice.session.release
  const { publicKeys, quorum } = alice.room.config
  const able = people.filter(({ key }) => publicKeys.includes(key))
  for (const person of able.slice(0, quorum)) {
    await waitFor(() => person.session.sync().then(() => person.session.release?.request === code))
    await sign(person)
  }
  await reach(able[0].session, 'publish')
  await able[0].session.publish()
  for (const { session } of people) {
    await waitFor(() => session.sync().then(() => session.live?.version === version))
  }
}

async function start(world) {
  const { t, testnet, pear } = world
  const alice = { name: 'alice', key: 'alice', project: await makeProject(t, pear) }
  alice.room = await makeRoom(t, testnet, 'alice')
  await alice.room.create('Chat')
  world.id = alice.room.room.id
  await enter(world, alice)
  const people = [alice]
  for (const name of ['bob', 'carol']) people.push(await join(world, alice, name))
  await waitFor(() => alice.room.keys.length === people.length)
  await alice.session.setup(keysOf(alice), QUORUM)
  remember(world, alice)
  for (const { session } of people) await waitFor(() => session.sync().then(() => session.signing))
  return people
}

async function join(world, owner, name) {
  if (!owner.room) await open(world, owner)
  const person = { name, key: name, room: await makeRoom(world.t, world.testnet, name) }
  await person.room.join(await owner.room.invite())
  await enter(world, person)
  return person
}

async function open(world, person) {
  person.room = await makeRoom(world.t, world.testnet, person.name, person.dir)
  await person.room.enter({ id: world.id })
  await enter(world, person)
}

async function enter(world, person) {
  const { room, project = null, key } = person
  person.dir = room.dir
  const pear = noisy(world)
  if (project) project.pear = pear
  person.session = await makeSession(world.t, { room, project, pear, key })
  room.onchange = () => person.session.sync().catch(noop)
  await room.addKey(key)
}

function noisy(world) {
  return async (command, args) => {
    const { pear, random, noise } = world
    const luck = command === 'multisig link' ? 1 : random()
    if (luck < noise / 2) throw new Error('offline')
    if (random() < noise) await new Promise((resolve) => setTimeout(resolve, random() * 60))
    const result = await pear(command, args)
    if (luck < noise) throw new Error('connection lost')
    return result
  }
}

function actions({ room, project, session }) {
  if (!room) return [restart]
  const all = [sign, sign, sign, again, junk, copied, publish, publish, restart]
  if (!project) return [...all, forge]
  if (session.step === 'request') return [request, request, restart]
  if (session.step === 'live') return [upload, upload, move, move, publish, restart]
  if (session.step === 'publish') return [...all, publish, publish, publish, upload]
  if (session.step === 'sign') return [...all, upload]
  return [upload, upload, publish, restart]
}

async function sign({ key, session }) {
  const { release } = session
  if (!release?.request) return
  await session.check()
  await session.sign(`${release.request}by${key}`)
}

async function again({ key, session, room }, { random }) {
  const { release } = session
  if (!release?.request) return
  await room.sign(release, `${release.request}by${key}x${Math.floor(random() * 9)}`)
}

async function junk({ session, room }, { random }) {
  const code = pick(random, ['junk', '--config', '$(id)', 'request1bymallory'])
  if (session.release) await room.sign(session.release, code)
}

async function copied({ session, room }, { random }) {
  const { signatures } = room.data
  if (signatures.length) await room.sign(session.release, pick(random, signatures).signature)
}

async function publish({ session }) {
  if (session.release?.request) await session.publish()
}

async function upload({ project, session, room }) {
  const live = await session.signing.fresh()
  if (live) project.raise(project.next(live.version))
  makeApp(project.dir, HOST)
  await session.upload()
  await waitFor(() => room.latest?.version === project.pkg.version)
}

async function move(person, { random }) {
  const { session } = person
  if (session.step !== 'live' || !session.live) return
  const keys = keysOf(person).filter(() => random() < 0.8)
  const quorum = Math.ceil(random() * keys.length)
  await session.setup(keys, quorum)
}

async function request({ session }) {
  if (session.step === 'request') await session.request()
}

async function forge({ room }) {
  const writes = [
    () => room.setConfig({ publicKeys: ['mallory'], namespace: 'chat', quorum: 1 }),
    () => room.release({ version: '9.9.9', source: 'mallory', live: true }),
    () => cero.del(room.room.releases, room.latest?.id || '1.0.0')
  ]
  for (const write of writes) {
    const error = await write().then(noop, (error) => error)
    if (error?.code !== 'REFUSED') throw new TypeError(`A guest could write: ${write}`)
  }
}

async function restart(person, world) {
  if (!person.room) return open(world, person)
  const { room, session } = person
  person.room = person.session = null
  session.seeds.close()
  await room.close()
}

async function check(world, people) {
  const { pear, configs } = world
  const problems = []
  if (people[0].project) remember(world, people[0])
  for (const { signed, quorum, version } of pear.commits) {
    if (signed < quorum) problems.push(`${version} published with ${signed} signatures`)
  }
  pear.commits.forEach(({ version }, i, all) => {
    if (i && compare(version, all[i - 1].version) < 0) problems.push(`went back to ${version}`)
  })
  for (const { name, room, session } of people) {
    if (!room) continue
    do await session.sync().catch(noop)
    while (session.syncing)
    const { release, signatures } = session
    const valid = release?.request ? signers(pear, room, signatures) : 0
    if (signatures.length > valid) problems.push(`${name} counts ${signatures} but ${valid} valid`)
    if (!configs.has(configOf(room.config))) problems.push(`${name} has a config nobody made`)
  }
  return problems
}

function agree({ pear }, people) {
  return waitFor(async () => {
    const seen = new Set()
    for (const { room, session } of people) {
      await session.sync()
      const { config, releases, signatures } = room.data
      seen.add(JSON.stringify([config, byId(releases), byId(signatures)]))
      const { release } = session
      const open = release?.request && !release.live
      const codes = open ? room.signatures(release).map(({ signature }) => signature) : []
      if (session.signatures.length !== signers(pear, room, codes)) return false
    }
    return seen.size === 1
  })
}

function signers(pear, room, codes) {
  const { source, request } = room.latest || {}
  const { publicKeys } = room.config
  const valid = codes.flatMap((code) => {
    try {
      return [...pear.signers(source, request, [code], publicKeys)]
    } catch {
      return []
    }
  })
  return new Set(valid).size
}

function keysOf({ room }) {
  return room.keys.map(({ key }) => key)
}

function remember({ configs }, { project }) {
  configs.add(configOf(project.multisig))
}

function configOf({ publicKeys, namespace, quorum }) {
  return JSON.stringify([publicKeys, namespace, quorum])
}

function byId(rows) {
  return rows.toSorted((a, b) => (a.id < b.id ? -1 : 1))
}

function pick(random, list) {
  return list[Math.floor(random() * list.length)]
}

function makeRandom(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}

function noop() {}
