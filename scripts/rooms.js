#!/usr/bin/env node

// One device as the rooms it is in grow, outside the suite: built up to 100, 1,000 and 5,000 rooms through the SDK,
// a message in each, launched three times at each size with every room closed: one room opened to its first read
// and written in, then 16 more opened and closed again; the fastest of each time, the median of the rest. A pause of
// the machine only adds time, so the fastest run is what the code costs. Fails when a launch, that open or that
// write takes over three times what it does at 100 (and a millisecond more), a room takes over three times the time
// or twice the disk to build, the launch, the 16 rooms open or closed again add over 64 MB more resident memory than
// they do there, or the launch or the close leaves more cores or rooms open; and when a size takes over ten minutes
// to build or launch.

import { execFileSync } from 'child_process'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join, resolve } from 'path'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// the runtime itself: the bare wrapper ignores the signal a timeout ends it with
const bare = createRequire(import.meta.url)('bare-runtime')()
const worker = join(root, 'packages/cero/test/manual/rooms.js')

const RUNS = 3
const FACTOR = 3
const MEMORY = 64
const MINUTES = 10
// what a size may leave free on the disk, at least
const FREE = 10 * 1024 ** 3
// a process to every 1,000 rooms
const CHUNK = 1000
const SIZES = [100, 1000, 5000]
// a millisecond more at least: under one, the clock's noise
const slower = (base) => Math.max(base * FACTOR, base + 1)
const LIMITS = {
  'build ms/room': slower,
  'disk KB/room': (base) => base * 2,
  'launch ms': slower,
  'open ms': slower,
  'write ms': slower,
  'launch MB': (base) => base + MEMORY,
  '16 open MB': (base) => base + MEMORY,
  'closed MB': (base) => base + MEMORY,
  cores: (base) => base,
  'rooms open': (base) => base,
  'cores after': (base) => base
}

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

const dir = mkdtempSync(join(tmpdir(), 'cero-rooms-'))
const rows = []
const unfinished = []
try {
  let built = 0
  for (const rooms of SIZES) {
    const row = { rooms }
    const each = used(dir) / Math.max(built, 1)
    if (free(dir) - each * (rooms - built) * 2 < FREE) {
      unfinished.push(`${rooms} rooms: stopped, it would leave under 10 GB free`)
      break
    }
    const start = Date.now()
    const from = built
    try {
      while (built < rooms) {
        const left = timeout - (Date.now() - start)
        if (left <= 0) throw Object.assign(new Error(), { code: 'ETIMEDOUT' })
        const count = Math.min(CHUNK, rooms - built)
        run(left, 'build', dir, built, count)
        built += count
      }
      row['build ms/room'] = round((Date.now() - start) / (rooms - from))
      row['disk KB/room'] = round(used(dir) / 1024 / rooms)
      const runs = Array.from({ length: RUNS }, () => run(timeout, 'launch', dir))
      const mid = (name) => median(runs.map((r) => r[name]))
      const fastest = (name) => Math.min(...runs.map((r) => r[name]))
      Object.assign(row, {
        'launch ms': round(fastest('launch')),
        'launch MB': mb(mid('rss')),
        cores: mid('cores'),
        'rooms open': mid('rooms'),
        'open ms': round(fastest('open')),
        'write ms': round(fastest('write')),
        '16 open MB': mb(mid('opened')),
        'closed MB': mb(mid('closed')),
        'cores after': median(runs.map((r) => r.after.cores))
      })
    } catch (err) {
      rows.push(row)
      unfinished.push(`${rooms} rooms: ${late(err)}`)
      break
    }
    rows.push(row)
    console.error(`${rooms} rooms measured`)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.table(rows)

const [base, ...larger] = rows
const over = [...unfinished]
for (const row of larger) {
  for (const [name, limit] of Object.entries(LIMITS)) {
    if (!(name in row) || row[name] <= limit(base[name])) continue
    over.push(`${name} at ${row.rooms} rooms: ${row[name]}, over ${round(limit(base[name]))}`)
  }
}
if (over.length) {
  console.error(over.join('\n'))
  process.exit(1)
}
