// One process of `npm run test:members`: scripts/members.js runs it and reads the lines of JSON it prints.
//   build <dir> <seats> <from> <count> [id]   adds members to the room <id> of the root in <dir>, or to a new one
//   open <dir> <id> <member>                  launches it, opens the room, reads a page of members and <member>
//   serve <dir> <id> <role>                   opens the room, writes in it, mints an invite at <role>, and writes
//                                             again at each `write` line on stdin, until `close`
//   sync <dir> <bootstrap> <invite>           a device of someone else joins through <invite> and syncs the room,
//                                             then waits for the next write
import process from 'process'
import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import createTestnet from '@hyperswarm/testnet'
import { Identity } from '@cero-base/core/identity'

import { cero } from '../../src/index.js'
import { spec } from '../fixtures/spec/index.js'

// members added in one apply: a syncing device lands on the admin's view only 16 applies behind, as it would in a
// room every member joined through the log
const BATCH = 25
// with `readers`, the members whose device is a writer; the rest read
const WRITERS = 5

const now = () => Number(process.hrtime.bigint()) / 1e6
const rss = () => process.memoryUsage().rss
// the cores some session still uses
const cores = (me) => [...me.database.store.cores.map.values()].filter((core) => !core.gc).length

// what a join leaves once its keys were read: the member, her device's seat and, at a rank that
// writes, the device as a writer. Written by the room's own apply, a batch riding on a note the admin
// writes: no join per member, so her writer core holds no block
function admitting(db) {
  const batches = []
  const { apply } = db.dispatcher
  db.dispatcher.apply = async (nodes, view, host) => {
    const result = await apply(nodes, view, host)
    if (batches.length && result.landed.length) await admit(db, view, host, batches.shift())
    return result
  }
  return batches
}

async function admit(db, view, host, members) {
  const counters = `@${db.ns}/counters`
  const tx = view.transaction()
  const index = async (name) => (await tx.get(counters, { name }))?.value ?? 0
  let m = await index('members')
  let d = await index('devices')
  for (const { identity, writer, device, role, ts } of members) {
    const memberId = hid.encode(identity)
    const member = { id: memberId, key: writer, role, createdAt: ts, updatedAt: ts, index: ++m }
    await tx.insert(`@${db.ns}/members`, member)
    const seat = { id: hid.encode(writer), memberId, createdAt: ts, updatedAt: ts, index: ++d }
    await tx.insert(`@${db.ns}/devices`, { ...seat, key: device, proof: null, chain: device })
  }
  await tx.insert(counters, { name: 'members', value: m })
  await tx.insert(counters, { name: 'devices', value: d })
  await tx.flush()
  await view.flush()
  for (const { writer, role } of members) {
    if (role !== 'reader') await host.addWriter(writer, { isIndexer: true })
  }
}

async function build(me, seats, from, count, id) {
  const room = id ? await cero.open(me.team, { id }) : await cero.open(me.team, { name: 'members' })
  const batches = admitting(room.database)
  let member = null
  for (let done = 0; done < count; done += BATCH) {
    const ts = Date.now()
    const batch = []
    for (let i = from + done; i < from + Math.min(done + BATCH, count); i++) {
      const role = seats === 'writers' || i < WRITERS ? 'member' : 'reader'
      const [identity, writer, device] = [0, 1, 2].map(() => Identity.randomBytes(32))
      batch.push({ identity, writer, device, role, ts })
    }
    batches.push(batch)
    await cero.put(room.notes, { text: `members ${from + done}` })
    if (batches.length) throw new Error('the batch was not applied')
    member = hid.encode(batch[batch.length - 1].identity)
    const added = from + done + batch.length
    if (added % 10000 === 0) console.error(`${added} members, ${Math.round(rss() / 1048576)} MB`)
  }
  await cero.close(room)
  return { id: room.id, member }
}

// the first read, as an app showing the room makes it: the next ones read what it cached
async function timed(fn) {
  const at = now()
  await fn()
  return now() - at
}

async function open(dir, opts, id, member) {
  const before = rss()
  const start = now()
  const me = await cero(dir, spec, opts)
  const room = await cero.open(me.team, { id })
  const result = { open: now() - start }
  // the room's writers read into the device's topics row: a read before it ends waits for it
  await me.topics.store.follow()
  result.settled = now() - start
  result.rss = rss() - before
  result.cores = cores(me)
  result.page = await timed(() => cero.get(room.members, { limit: 50 }))
  result.one = await timed(async () => {
    if (!(await cero.get(room.members, member)).data) throw new Error('no such member')
  })
  await cero.close(room)
  return { me, ...result }
}

async function serve(dir, opts, id, role, testnet) {
  const me = await cero(dir, spec, opts)
  const room = await cero.open(me.team, { id })
  await cero.put(room.messages, { text: 'latest' })
  const invite = await cero.invite(room, { role })
  console.log(JSON.stringify({ bootstrap: testnet.bootstrap, invite }))
  for await (const chunk of process.stdin) {
    const lines = b4a.toString(chunk).split('\n')
    for (const line of lines) {
      if (line === 'write') await cero.put(room.messages, { text: `ping ${Date.now()}` })
    }
    if (lines.includes('close')) break
  }
  await cero.close(room)
  return { me }
}

// the first message whose text passes `fn`, as the room's watch shows it
async function message(room, fn) {
  for await (const { data } of cero.watch(room.messages)) {
    const found = data.find((m) => fn(m.text))
    if (found) return found
  }
}

async function sync(dir, opts, invite) {
  const before = rss()
  const start = now()
  const me = await cero(dir, spec, opts)
  const room = await cero.open(me.team, { invite })
  await message(room, (text) => text === 'latest')
  const result = { sync: now() - start, rss: rss() - before, cores: cores(me) }
  // the next write is timed once the join has settled here: its request goes once the admin saw the keys read
  const own = hid.encode(room.database.writerKey)
  for await (const { data } of cero.watch(room.requests)) if (!data.some((r) => r.id === own)) break
  await me.topics.store.follow()
  result.settled = now() - start
  const { total } = await cero.get(room.members, { limit: 1, total: true })
  console.log(JSON.stringify({ ...result, members: total }))
  const { text } = await message(room, (text) => text.startsWith('ping '))
  result.write = Date.now() - Number(text.slice(5))
  await cero.close(room)
  return { me, ...result }
}

const [mode, dir, ...rest] = process.argv.slice(2)
const testnet = mode === 'sync' ? null : await createTestnet(3)
const opts = { bootstrap: testnet ? testnet.bootstrap : JSON.parse(rest[0]) }

let me = null
let result = null
if (mode === 'build') {
  me = await cero(dir, spec, opts)
  const [seats, from, count, id] = rest
  result = await build(me, seats, Number(from), Number(count), id)
} else if (mode === 'open') {
  ;({ me, ...result } = await open(dir, opts, rest[0], rest[1]))
} else if (mode === 'serve') {
  ;({ me, ...result } = await serve(dir, opts, rest[0], rest[1], testnet))
} else {
  ;({ me, ...result } = await sync(dir, opts, rest[1]))
}
// the pass over the changed rows has finished: the next launch has none to read
await me.topics.store.follow()
await me.close()
await testnet?.destroy()
console.log(JSON.stringify(result))
