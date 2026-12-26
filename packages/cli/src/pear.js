import process from 'bare-process'
import { spawn } from 'bare-subprocess'

const INSTALL = 'curl https://install.pears.com/pear.sh | sh'
const MISSING = `Pear is not installed. Run: ${INSTALL}`
const MINIMUM = '3.8.1'
const FEW_COPIES =
  'This computer cannot reach 2 others that have the release. Open cero on one more, then try again'

export function follow(command, args = [], { cwd, onevent = noop } = {}) {
  const child = start([...command.split(' '), '--json', ...args], {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const events = []
  let failure = null
  let errors = ''

  const done = new Promise((resolve, reject) => {
    lines(child.stdout, (line) => {
      const event = parse(line)
      if (!event) return
      if (event.tag === 'error') failure = new Error(reason(event.data))
      else if (command !== 'seed') events.push(event)
      onevent(event)
    })
    child.stderr.on('data', (data) => (errors += data))
    child.on('error', () => reject(new Error(MISSING)))
    child.on('close', (code) => {
      if (failure) return reject(failure)
      if (code !== 0) return reject(new Error(errors.trim() || `pear ${command} stopped`))
      resolve(events)
    })
  })

  return { done, stop: () => child.kill() }
}

export async function pear(command, args, opts) {
  const events = await follow(command, args, opts).done
  return (tag) => events.find((event) => event.tag === tag)?.data
}

export function terminal(file, args) {
  process.on('SIGINT', noop)
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: 'inherit' })
    child.on('error', reject)
    child.on('exit', resolve)
  }).finally(() => process.off('SIGINT', noop))
}

export async function checkVersion() {
  const version = await new Promise((resolve, reject) => {
    const child = start(['-v'], { stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.on('data', (data) => (out += data))
    child.on('error', () => reject(new Error(MISSING)))
    child.on('close', () => resolve(out.match(/SemVer=(\d+\.\d+\.\d+)/)?.[1]))
  })
  if (!version || compare(version, MINIMUM) < 0) {
    throw new Error(
      `Pear ${MINIMUM} or newer is needed. It updates itself, so try again in a minute.\n` +
        `  If that does not help, delete the file "pear" that runs now, then run: ${INSTALL}`
    )
  }
}

export function compare(a, b) {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  const at = left.findIndex((n, i) => n !== right[i])
  return at === -1 ? 0 : left[at] - right[at]
}

function start(args, opts) {
  try {
    return spawn('pear', args, opts)
  } catch {
    throw new Error(MISSING)
  }
}

function lines(stream, online) {
  let rest = ''
  stream.setEncoding?.('utf8')
  stream.on('data', (data) => {
    const parts = (rest + data).split('\n')
    rest = parts.pop()
    parts.forEach(online)
  })
  stream.on('end', () => rest && online(rest))
}

function parse(line) {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

function reason({ message, code }) {
  const text = String(message || code)
  if (text.includes('INSUFFICIENT_PEERS')) return FEW_COPIES
  return text.split('\n')[0].replace(/^Error: /, '')
}

function noop() {}
