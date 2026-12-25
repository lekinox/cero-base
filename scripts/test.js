import { execFileSync, spawn } from 'child_process'
import { globSync, mkdtempSync, rmdirSync, rmSync, statfsSync, statSync } from 'fs'
import { availableParallelism, tmpdir, totalmem } from 'os'
import { basename, dirname, join } from 'path'
import process from 'process'
import { fileURLToPath, pathToFileURL } from 'url'

import { bytes, mount } from './ram.js'
import { batches, complete, pack, schedule } from './suites.js'

const [runtime, group] = process.argv.slice(2)
const all = group === 'all'
const children = new Set()
const partition = fileURLToPath(new URL('../packages/core/test/helpers/part.js', import.meta.url))
let stopped = false
process.on('SIGTERM', stop)
process.on('SIGINT', stop)

const ram = all && !process.env.CI && !process.env.TEST_DISK && temporary()
try {
  const cpus = availableParallelism()
  const limit = ram
    ? Math.min(28, cpus * 2, Math.floor(totalmem() / 1024 ** 3))
    : Math.min(10, cpus)
  const jobs = Number(process.env.TEST_JOBS || limit)
  const queues = all
    ? batches(
        { core: files('core'), cero: files('cero'), tools: files('tools'), cli: files('cli') },
        jobs
      )
    : [schedule(basename(process.cwd()), files(), jobs, group)]
  console.log(
    `# ${jobs} worker${jobs === 1 ? '' : 's'}, ${ram ? 'RAM' : 'system temporary directory'}`
  )
  for (const phase of queues) {
    const queue = ram && jobs >= 8 ? pack(phase, jobs) : phase.map((job) => [job])
    const length = Math.min(queue.length, jobs)
    await Promise.all(Array.from({ length }, () => worker(queue)))
  }
} finally {
  if (ram) ram.close()
}

function files(pkg) {
  return globSync('**/*.test.js', { cwd: pkg ? join('packages', pkg, 'test') : 'test' })
}

function stop(signal) {
  stopped = true
  process.exitCode = signal === 'SIGINT' ? 130 : 143
  for (const child of children) child.kill(signal)
}

async function worker(queue) {
  while (!stopped && queue.length) {
    const batch = queue.shift()
    const entries = batch.map(({ suite, part }) => ({
      file: all ? join('packages', suite.pkg, suite.file) : suite.file,
      part,
      count: suite.count
    }))
    const label = entries
      .map(({ file, part, count }) => (count > 1 ? `${file} (${part + 1}/${count})` : file))
      .join(' + ')
    const env = { ...process.env }
    if (ram) env.TMPDIR = ram.dir
    const shared = entries.length > 1 || entries[0].count > 1
    if (shared) {
      for (const entry of entries) entry.file = pathToFileURL(entry.file)
      env.CERO_TEST = JSON.stringify(entries)
    }
    const target = shared ? partition : entries[0].file
    const child = spawn('brittle-' + runtime, [basename(target)], {
      cwd: dirname(target),
      env,
      stdio: ['ignore', 'pipe', 'inherit']
    })
    children.add(child)
    let output = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => (output += chunk))
    child.on('error', (error) => console.error(error.message))
    const code = await new Promise((resolve) => child.on('close', resolve))
    children.delete(child)
    if (stopped) return
    const plan = output.match(/^# registered (.+)\n/m)
    if (plan) output = output.replace(plan[0], '')
    console.log(`# ${label}\n${output}`)
    if (code !== 0 || !complete(batch, plan?.[1], output)) {
      console.error(`Failed or incomplete suite: ${label}`)
      process.exitCode = 1
    }
  }
}

function temporary() {
  if (totalmem() < 8 * 1024 ** 3) return
  try {
    if (process.platform === 'linux') {
      const fs = statfsSync('/dev/shm')
      if (fs.type !== 0x01021994 || fs.bavail * fs.bsize < bytes) return
      const dir = mkdtempSync('/dev/shm/cero-')
      return { dir, close: () => rmSync(dir, { recursive: true }) }
    }
    if (process.platform !== 'darwin') return
    const dir = mkdtempSync(join(tmpdir(), 'cero-'))
    const parent = statSync(dir).dev
    let detach
    try {
      detach = mount(dir, (cmd, args, input) =>
        execFileSync(cmd, args, { input, encoding: 'utf8', stdio: 'pipe' })
      )
      if (statSync(dir).dev === parent) throw new Error('RAM volume did not mount')
      return { dir, close }
    } catch (error) {
      close()
      throw error
    }

    function close() {
      if (detach) detach()
      rmdirSync(dir)
    }
  } catch {
    console.warn('# RAM storage unavailable, using the system temporary directory')
  }
}
