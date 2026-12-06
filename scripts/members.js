#!/usr/bin/env node

// One room as its members grow, outside the suite: built up to 1,000, 10,000 and 100,000 members, as their joins
// leave them, every member's device a writer (`writers`, what a join does) or five (`readers`). At each size the
// admin's device opens it three times, and three times a device of someone else joins a copy of it over a local link,
// syncs it and, once settled, waits for one more write of the admin's; the median of each. Fails when an open, its
// settling, a sync, its settling, that write or a read of members takes over three times what it does at 1,000 (and
// a millisecond more), or an open or a sync adds over 64 MB more resident memory than it does there; and when a size
// takes over ten minutes to build, open or sync, or the other device holds fewer members than the room.

import { execFileSync, spawn } from 'child_process'
import { cpSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join, resolve } from 'path'
import { createRequire } from 'module'
import { createInterface } from 'readline'
import { fileURLToPath } from 'url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// the runtime itself: the bare wrapper ignores the signal a timeout ends it with
const bare = createRequire(import.meta.url)('bare-runtime')()
const worker = join(root, 'packages/cero/test/manual/members.js')

const RUNS = 3
const FACTOR = 3
const MEMORY = 64
const MINUTES = 10
// what a size may leave free on the disk, at least
const FREE = 10 * 1024 ** 3
// the rank the other device joins at, by who writes
const SEATS = { writers: 'member', readers: 'reader' }
// a millisecond more at least: under one, the clock's noise
const slower = (base) => Math.max(base * FACTOR, base + 1)
const LIMITS = {
  'open ms': slower,
  'settled ms': slower,
  'sync ms': slower,
  'sync settled ms': slower,
  'write ms': slower,
  'page ms': slower,
  'one ms': slower,
  'open MB': (base) => base + MEMORY,
  'sync MB': (base) => base + MEMORY
}

const flag = process.argv.indexOf('--max')
const max = flag === -1 ? 100000 : Number(process.argv[flag + 1])
const sizes = [1000, 10000, 100000].filter((size) => size <= max)
if (!sizes.length) throw new Error('--max takes a number of members, 1000 or more')

const timeout = MINUTES * 60000
const run = (ms, ...args) =>
  JSON.parse(
    execFileSync(bare, [worker, ...args], {
      encoding: 'utf8',
      timeout: ms,
      stdio: ['ignore', 'pipe', 'inherit']
    })
  )
const round = (value) => Math.round(value * 10) / 10
const mb = (bytes) => round(bytes / 1048576)
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
const free = (dir) =>
  Number(execFileSync('df', ['-k', dir], { encoding: 'utf8' }).split('\n')[1].split(/\s+/)[3]) *
  1024
const used = (dir) =>
  Number(execFileSync('du', ['-sk', dir], { encoding: 'utf8' }).split('\t')[0]) * 1024
const late = (err) =>
  err.code === 'ETIMEDOUT' ? `did not finish in ${MINUTES} minutes` : err.message

// the admin's device serves a copy of the room, a device of someone else joins it and syncs, then the admin writes
// once more. A copy: the devices of the runs before, gone, would be in the room
async function sync(dir, id, role) {
  const copy = mkdtempSync(join(tmpdir(), 'cero-members-copy-'))
  cpSync(dir, copy, { recursive: true })
  // a copied store is refused as one, unless its device file goes
  rmSync(join(copy, 'main/CORESTORE'))
  const device = mkdtempSync(join(tmpdir(), 'cero-members-device-'))
  const started = []
  const timer = setTimeout(() => {
    for (const one of started) one.late()
  }, timeout)
  try {
    const admin = piped(started, 'serve', copy, id, role)
    const { bootstrap, invite } = await admin.next()
    const joiner = piped(started, 'sync', device, JSON.stringify(bootstrap), invite)
    const { members } = await joiner.next()
    admin.child.stdin.write('write\n')
    const result = await joiner.next()
    admin.child.stdin.write('close\n')
    await admin.next()
    return { ...result, members }
  } finally {
    clearTimeout(timer)
    for (const one of started) one.child.kill()
    await Promise.all(started.map((one) => one.exited))
    rmSync(device, { recursive: true, force: true })
    rmSync(copy, { recursive: true, force: true })
  }
}

// a worker read line by line, each a line of JSON
function piped(started, ...args) {
  const child = spawn(bare, [worker, ...args], { stdio: ['pipe', 'pipe', 'inherit'] })
  const exited = new Promise((resolve) => child.once('exit', resolve))
  const it = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let code = null
  const one = {
    child,
    exited,
    late() {
      code = 'ETIMEDOUT'
      child.kill()
    },
    async next() {
      const { value, done } = await it.next()
      if (!done) return JSON.parse(value)
      throw Object.assign(new Error(`${args[0]} ended with ${await exited}`), { code })
    }
  }
  started.push(one)
  return one
}

const rows = []
const unfinished = []
for (const [seats, role] of Object.entries(SEATS)) {
  const dir = mkdtempSync(join(tmpdir(), `cero-members-${seats}-`))
  try {
    let built = 0
    let id = null
    let member = null
    for (const members of sizes) {
      const row = { seats, members }
      const each = used(dir) / Math.max(built, 1)
      if (free(dir) - each * (members - built) * 2 < FREE) {
        unfinished.push(`${seats} at ${members} members: stopped, it would leave under 10 GB free`)
        break
      }
      const start = Date.now()
      try {
        ;({ id, member } = run(
          timeout,
          'build',
          dir,
          seats,
          built,
          members - built,
          ...(id ? [id] : [])
        ))
        built = members
        row['build s'] = round((Date.now() - start) / 1000)
        row['disk MB'] = mb(used(dir))
        const opens = Array.from({ length: RUNS }, () => run(timeout, 'open', dir, id, member))
        row['open ms'] = round(median(opens.map((r) => r.open)))
        row['settled ms'] = round(median(opens.map((r) => r.settled)))
        row['open MB'] = mb(median(opens.map((r) => r.rss)))
        row['open cores'] = median(opens.map((r) => r.cores))
        row['page ms'] = round(median(opens.map((r) => r.page)))
        row['one ms'] = round(median(opens.map((r) => r.one)))
        const syncs = []
        for (let i = 0; i < RUNS; i++) syncs.push(await sync(dir, id, role))
        const short = syncs.find((r) => r.members < members)
        if (short) throw new Error(`the other device holds ${short.members} members`)
        row['sync ms'] = round(median(syncs.map((r) => r.sync)))
        row['sync settled ms'] = round(median(syncs.map((r) => r.settled)))
        row['sync MB'] = mb(median(syncs.map((r) => r.rss)))
        row['sync cores'] = median(syncs.map((r) => r.cores))
        row['write ms'] = round(median(syncs.map((r) => r.write)))
      } catch (err) {
        rows.push(row)
        unfinished.push(`${seats} at ${members} members: ${late(err)}`)
        break
      }
      rows.push(row)
      console.error(`${seats}: ${members} members measured`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.table(rows)

const over = [...unfinished]
for (const seats of Object.keys(SEATS)) {
  const [base, ...larger] = rows.filter((row) => row.seats === seats)
  for (const row of larger) {
    for (const [name, limit] of Object.entries(LIMITS)) {
      if (!(name in row) || row[name] <= limit(base[name])) continue
      over.push(
        `${name} with ${seats} at ${row.members} members: ${row[name]}, over ${round(limit(base[name]))}`
      )
    }
  }
}
if (over.length) {
  console.error(over.join('\n'))
  process.exit(1)
}
