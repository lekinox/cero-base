// One process of `npm run test:rooms`: scripts/rooms.js runs it and reads the line of JSON it prints.
//   build <dir> <from> <count>   creates rooms in the root in <dir>, a message in each, and closes them
//   launch <dir>                 launches it, then opens one room, writes in it, opens 16 more and closes them
import process from 'process'
import createTestnet from '@hyperswarm/testnet'

import { cero } from '../../src/index.js'
import { spec } from '../fixtures/spec/index.js'

const OPENED = 16
const WRITES = 5

const now = () => Number(process.hrtime.bigint()) / 1e6
const rss = () => process.memoryUsage().rss

async function build(me, from, count) {
  for (let i = from; i < from + count; i++) {
    const room = await cero.open(me.team, { name: `room ${i}` })
    await cero.put(room.messages, { text: `hello ${i}` })
    await cero.close(room)
  }
  return {}
}

// what the device holds open: cores some session still uses, and rooms
function held(me) {
  const cores = [...me.database.store.cores.map.values()].filter((core) => !core.gc).length
  return { cores, rooms: me.shared.contexts.length }
}

async function launch(dir, opts) {
  const before = rss()
  const start = now()
  const me = await cero(dir, spec, opts)
  const launch = now() - start
  const result = { launch, rss: rss() - before, ...held(me) }

  const { data: rows } = await cero.get(me.team, { limit: OPENED + 1 })
  const [first, ...others] = rows.map((row) => row.id)

  // to the first read: what an app shows as the room comes up
  const at = now()
  const room = await cero.open(me.team, { id: first })
  await cero.get(room.messages)
  result.open = now() - at

  // the quickest of a few: the first ones pay for what a fresh process has yet to load
  const writes = []
  for (let i = 0; i < WRITES; i++) {
    const at = now()
    await cero.put(room.messages, { text: `write ${i}` })
    writes.push(now() - at)
  }
  result.write = Math.min(...writes)
  await cero.close(room)

  const rooms = []
  for (const id of others) {
    const room = await cero.open(me.team, { id })
    await cero.get(room.messages)
    rooms.push(room)
  }
  result.opened = rss() - before
  for (const room of rooms) await cero.close(room)
  result.closed = rss() - before
  result.after = held(me)
  return { me, ...result }
}

const [mode, dir, ...rest] = process.argv.slice(2)
const testnet = await createTestnet(3)
// a closed room is closed: none is kept open for a reopen
const opts = { bootstrap: testnet.bootstrap, handles: { idle: 0 } }

let me = null
let result = null
if (mode === 'build') {
  me = await cero(dir, spec, opts)
  result = await build(me, Number(rest[0]), Number(rest[1]))
} else {
  ;({ me, ...result } = await launch(dir, opts))
}
await me.close()
await testnet.destroy()
console.log(JSON.stringify(result))
