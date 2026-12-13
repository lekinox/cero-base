#!/usr/bin/env node

import os from 'os'
import readline from 'readline'
import { mkdtempSync } from 'fs'
import { join } from 'path'
import { cero } from '@cero-base/cero'
import { spec } from 'chat-backend'
import { errorMessage } from 'chat-backend/errors'

const HELP = `chat-terminal — a tiny p2p chat over cero

Usage:
  chat-terminal [--storage <dir>] [--name <name>]                   create a room (host)
  chat-terminal --join <invite> [--storage <dir>] [--name <name>]   join a room
  chat-terminal --phrase --storage <dir>                              recover your identity on this machine
  chat-terminal --link <invite> --storage <dir>                       link this machine as a device of yours
  chat-terminal --help

Options:
  --join <invite>     join an existing room (default: create a new one)
  --phrase            read the phrase printed on your first run from stdin; makes this machine your device too
  --link <invite>     a device invite from /link on a machine of yours; same, with no phrase here
  --name <name>       display name (default: hostname)
  --storage <dir>     storage directory (default: a tmp dir)
  --bootstrap <h:p>   DHT bootstrap node, for a local testnet (or CERO_BOOTSTRAP)
  --help              show this help
`

main().catch((err) => {
  console.error(errorMessage(err, 'Chat could not start. Check your options and storage.'))
  process.exit(1)
})

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    process.stdout.write(HELP)
    return
  }

  const name = opts.name || os.hostname()
  const storage = opts.storage || mkdtempSync(join(os.tmpdir(), 'chat-terminal-'))
  const bootstrap = parseBootstrap(opts.bootstrap || process.env.CERO_BOOTSTRAP)

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false
  })
  const lines = rl[Symbol.asyncIterator]()
  if (opts.phrase) {
    console.log('# phrase:')
    opts.phrase = (await lines.next()).value?.trim()
    if (!opts.phrase) throw new Error('--phrase: no phrase on stdin')
  }

  const fresh = !opts.phrase && !opts.link && !(await cero.peek(storage, spec))
  const me = await cero(storage, spec, {
    name,
    bootstrap,
    phrase: opts.phrase,
    invite: opts.link,
    onpairing: (id) => console.log(`# device request ${id}: /approve it on your other machine`)
  })
  // a recovered or linked identity keeps its name unless one is given
  if (fresh || opts.name) await cero.set(me.profile, { name })

  const room = opts.join ? await cero.open(me.room, { invite: opts.join }) : await ownRoom(me, name)

  console.log(`# chat-terminal`)
  console.log(`# you: ${name} (${me.id.slice(0, 8)})`)
  console.log(`# room: ${room.id.slice(0, 8)}`)
  if (fresh) {
    console.log(`# phrase (keep it, it recovers you on another machine): ${await cero.reveal(me)}`)
  }
  if (!opts.join) {
    const inv = await cero.invite(room)
    console.log(`# invite (share to add peers):`)
    console.log(inv)
  }
  console.log(
    `# type a message and hit enter; /invite for another invite; /link to add a device of yours; /quit to exit`
  )

  // a device of yours asking in: approve it once the id matches the one it shows
  const requestStream = cero.watch(me.requests, { status: cero.STATUS.ASKING })
  const announced = new Set()
  requestStream.on('data', (event) => {
    for (const r of event.data) {
      if (announced.has(r.id)) continue
      announced.add(r.id)
      console.log(`# device request ${r.id}: /approve ${r.id} or /deny ${r.id}`)
    }
  })

  const names = new Map()
  const learn = (rows) => {
    for (const m of rows || []) if (m.name) names.set(m.id, m.name)
  }
  learn((await cero.get(room.members)).data)
  const memberStream = cero.watch(room.members)
  memberStream.on('data', (event) => learn(event.data))

  const stream = cero.watch(room.messages)
  const seen = new Set()
  stream.on('data', (event) => {
    for (const m of event.data) {
      if (seen.has(m.id)) continue
      seen.add(m.id)
      const who =
        names.get(m.createdBy) ||
        (m.createdBy === me.id ? name : m.createdBy?.slice(0, 8)) ||
        'peer'
      console.log(`<${printable(who)}> ${printable(m.text)}`)
    }
  })

  let closing = false
  async function shutdown() {
    if (closing) return
    closing = true
    memberStream.destroy()
    requestStream.destroy()
    stream.destroy()
    try {
      await cero.close(me)
    } catch {}
    process.exit(0)
  }

  process.on('SIGINT', shutdown)
  for await (const line of lines) {
    const text = line.trim()
    if (!text) continue
    if (text === '/quit') break
    if (text === '/invite') {
      console.log(await cero.invite(room))
      continue
    }
    if (text === '/link') {
      console.log(`# device invite (use it with --link on your other machine):`)
      console.log(await cero.invite(me))
      continue
    }
    const [command, id] = text.split(/\s+/)
    if (command === '/approve' || command === '/deny') {
      const { data } = await cero.get(me.requests, { status: cero.STATUS.ASKING })
      const request = data.find((r) => r.id === id)
      if (!request) {
        console.error('! No matching device request.')
        continue
      }
      if (command === '/approve') await cero.accept(me, request)
      else await cero.decline(me, request, { reason: 'denied' })
      console.log(`# device request ${id} ${command === '/approve' ? 'approved' : 'denied'}`)
      continue
    }
    try {
      await cero.put(room.messages, { text })
    } catch (err) {
      console.error(`! ${errorMessage(err)}`)
    }
  }
  await shutdown()
}

// a recovered identity already has rooms: reopen the first, otherwise create one
async function ownRoom(me, name) {
  const { data: rooms } = await cero.get(me.room)
  if (rooms.length) return cero.open(me.room, { id: rooms[0].id })
  return cero.open(me.room, { name: `${name}'s room` })
}

// a peer's string could carry terminal escapes
function printable(text) {
  return String(text).replace(/\p{Cc}/gu, '')
}

function parseBootstrap(raw) {
  if (!raw) return null
  return raw.split(',').map((pair) => {
    const [host, port] = pair.split(':')
    return { host, port: Number(port) }
  })
}

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--help' || a === '-h') out.help = true
    else if (a === '--create') out.create = true
    else if (a === '--join') out.join = argv[++i]
    else if (a === '--phrase') out.phrase = true
    else if (a === '--link') out.link = argv[++i]
    else if (a === '--name') out.name = argv[++i]
    else if (a === '--storage') out.storage = argv[++i]
    else if (a === '--bootstrap') out.bootstrap = argv[++i]
    else {
      out.help = true
      out._unknown = a
    }
  }
  return out
}
