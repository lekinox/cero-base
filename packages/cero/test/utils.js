import { Context } from '../src/contexts/context.js'

import {
  makePeer,
  makeTestnet,
  admit,
  randomTopic,
  waitFor
} from '../../core/test/helpers/index.js'

import { spec } from './fixtures/spec/index.js'
import { cero } from '../src/index.js'
import { get, open, invite, accept } from '../src/operators/index.js'

async function device(t, testnet, name, { ontrace, ...opts } = {}) {
  const { db, identity, network } = await makePeer(t, testnet, opts)
  if (!opts.key) await db.bootstrap({ name })
  const device = {
    network,
    ready: () => network.ready(),
    suspend: () => network.suspend(),
    resume: () => network.resume(),
    close: () => network.close()
  }
  const ctx = new Context(name, { device, identity, database: db }, { ontrace, onerror: t.fail })
  await ctx.ready()
  return { ctx, db, network }
}

async function joined(t, launch = {}) {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap, ...launch }
  const alice = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const { me: bob, ctx: theirs } = await member(t, room, opts)
  return { alice, bob, room, theirs, opts }
}

// one more member of `room`: invited, asked, let in
async function member(t, room, opts) {
  const me = await cero(await t.tmp(), spec, opts)
  const joining = open(me.team, { invite: await invite(room, { confirm: true }) })
  await accept(
    room,
    await waitFor(async () => (await get(room.requests, { admitted: false })).data[0])
  )
  return { me, ctx: await joining }
}

// a device of `me` linked in `dir`: invited, asked, let in
async function second(me, dir, opts) {
  const opening = cero(dir, spec, { ...opts, invite: await invite(me) })
  const request = await waitFor(async () => (await get(me.requests, { admitted: false })).data[0])
  await accept(me, request)
  return opening
}

function unbuilt(operators) {
  return Object.keys(operators).filter((name) => {
    try {
      operators[name]()?.catch?.(() => {})
      return false
    } catch (err) {
      return err.code === 'UNSUPPORTED'
    }
  })
}

// the first rows a watch hands, then it stops
async function first(stream) {
  const [{ data }] = await new Promise((resolve) => stream.once('data', (...args) => resolve(args)))
  stream.destroy()
  return data
}

export {
  first,
  makeTestnet,
  admit,
  randomTopic,
  waitFor,
  spec,
  device,
  unbuilt,
  joined,
  member,
  second
}
