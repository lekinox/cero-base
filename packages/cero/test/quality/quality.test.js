import test from 'brittle'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import * as acorn from 'acorn'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src')

// raised on purpose, in the change that adds the feature needing it, never to make a check pass
// Public rows, pagination, status filters, resumable delivery, handles shown nearby and the radio's online hint share this budget.
const LIMITS = { total: 4955, file: 220, fn: 40, depth: 3 }

// one file for one concern: these are larger than the rest, and named
const LARGER = {
  [path.join('calls', 'line.js')]: 233,
  [path.join('contexts', 'private.js')]: 269,
  [path.join('contexts', 'shared.js')]: 342,
  [path.join('lib', 'device.js')]: 262,
  [path.join('lib', 'pulse.js')]: 364,
  [path.join('rpc', 'client.js')]: 262
}

// the build and the three files it reads keep their own bar, the build tests
const CEROS = ['calls/media.js', ...['reserved', 'spec'].map((name) => `lib/${name}.js`)]
const KEPT = ['build', ...CEROS.map(path.normalize)]

const files = list(SRC)
  .map((file) => path.relative(SRC, file))
  .filter((file) => !KEPT.includes(file) && !KEPT.includes(path.dirname(file)))
  .map((file) => ({ file, text: fs.readFileSync(path.join(SRC, file), 'utf8') }))

test('size: each file and the whole stay small', (t) => {
  const sizes = files.map(({ file, text }) => ({ file, lines: code(text).length }))
  const over = sizes.filter(({ file, lines }) => lines > limitOf(file))
  t.alike(
    over,
    [],
    'no file past its limit: rethink it; a file is split only for reuse or a concern of its own'
  )
  const total = sizes.reduce((sum, { lines }) => sum + lines, 0)
  t.ok(total <= LIMITS.total, `${total} lines of code, at most ${LIMITS.total}`)
})

test('shape: no long function, no deep nesting', (t) => {
  const found = []
  for (const { file, text } of files) {
    const tree = acorn.parse(text, { ecmaVersion: 'latest', sourceType: 'module', locations: true })
    walk(tree, 0, (node, depth) => {
      const at = `${file}:${node.loc.start.line}`
      const lines = node.loc.end.line - node.loc.start.line + 1
      const long = FUNCTION.test(node.type) && lines > LIMITS.fn
      if (long) found.push(`${at} a function of ${lines} lines`)
      if (depth > LIMITS.depth) found.push(`${at} nested ${depth} deep`)
    })
  }
  t.alike(found, [])
})

test('rules: refs, no timers, nothing of another file reached into, comments of one line', (t) => {
  const found = []
  for (const { file, text: whole } of files) {
    // a doc block speaks to an app developer, in the app's words: the rules are for the code
    const text = whole.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ''))
    const lines = text.split('\n')
    lines.forEach((line, i) => {
      const said = line.split('//')[0]
      const at = `${file}:${i + 1}`
      for (const [rule, why] of RULES) {
        if (rule.test(said) && !(rule === TIMER && TIMED.includes(file))) found.push(`${at} ${why}`)
      }
      for (const [, name] of said.matchAll(/\b(?!this\b|super\b)[A-Za-z][\w.]*\.(_[a-zA-Z]\w*)/g)) {
        const own = new RegExp(`(this\\.${name}\\s*=|^\\s+(async\\s+)?(get\\s+)?${name}\\()`, 'm')
        if (!own.test(text)) found.push(`${at} ${name} belongs to another file`)
      }
      const run = COMMENT.test(line) && COMMENT.test(lines[i + 1] ?? '')
      if (run) found.push(`${at} a comment past one line`)
    })
  }
  t.alike(found, [])
})

function limitOf(file) {
  return LARGER[file] ?? LIMITS.file
}

function code(text) {
  const plain = text.replace(/\/\*[\s\S]*?\*\//g, '')
  return plain.split('\n').filter((line) => line.trim() && !line.trim().startsWith('//'))
}

function list(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const at = path.join(dir, entry.name)
    return entry.isDirectory() ? list(at) : entry.name.endsWith('.js') ? [at] : []
  })
}

const FUNCTION = /Function/
const COMMENT = /^\s*\/\//
// pulse, calls, the handoff before a sleep and the wait for a join have the only timers: a pace and a deadline, nothing polls
const TIMED = [
  'lib/pulse.js',
  'lib/handoff.js',
  'lib/wait.js',
  'calls/index.js',
  'calls/line.js'
].map(path.normalize)
const TIMER = /\bset(Timeout|Interval)\b/
const RULES = [
  [/\.(get|put|set|del|watch|call)\(\s*['"`]/, 'a table named by a string: use its ref'],
  [/\broom\b/, '"room": a shared context is ctx'],
  [TIMER, 'a timer: wait on what happens'],
  [/CeroError\.[A-Z_]+\(\s*['"`][^'"`]{31,}/, 'an error message past 30 characters'],
  [/^(?!.*onerror).*\bconsole\./, 'console: errors go to onerror']
]
const NESTS = /^(If|For|ForIn|ForOf|While|DoWhile|Switch|Try)Statement$/

function walk(node, depth, visit) {
  if (FUNCTION.test(node.type)) depth = 0
  if (NESTS.test(node.type)) depth++
  visit(node, depth)
  for (const value of Object.values(node)) {
    for (const child of [value].flat()) {
      if (child && typeof child.type === 'string') walk(child, depth, visit)
    }
  }
}

// what a UI bundle may pull in: nothing that loads a native module
const LIGHT = [
  ...['b4a', 'bare-abort-controller', 'compact-encoding', 'hypercore-id-encoding'],
  ...['ready-resource', 'sdp-transform', 'streamx'],
  ...['call', 'rpc', 'errors', 'utils', 'schema'].map((entry) => '@cero-base/core/' + entry)
]

test('light: the entries a UI bundle pulls in import nothing native', (t) => {
  // an import() counts: a bundler follows it as it does the ones at the top
  const IMPORT = /^(?:import|export) [^'\n]*?from '([^']+)'|\bimport\('([^']+)'\)/gm
  const COMMENT = /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm
  const reached = (file, seen = new Set()) => {
    if (seen.has(file)) return []
    seen.add(file)
    // without its comments: a type named in one imports nothing
    const text = fs.readFileSync(path.join(SRC, file), 'utf8').replace(COMMENT, '')
    const from = [...text.matchAll(IMPORT)].map(([, name, lazy]) => name ?? lazy)
    const local = from.filter((name) => name.startsWith('.'))
    const below = local.flatMap((name) => reached(path.join(path.dirname(file), name), seen))
    return [...from.filter((name) => !name.startsWith('.')), ...below]
  }
  // UI code may also import the extension helpers directly.
  for (const entry of [path.join('rpc', 'client.js'), path.join('extensions', 'index.js')]) {
    const heavy = reached(entry).filter((name) => !LIGHT.includes(name))
    t.alike([...new Set(heavy)], [], entry)
  }
  const allowed = new Set([
    ...LIGHT,
    'events',
    'framed-stream',
    'hyperschema/runtime',
    'protomux',
    'safety-catch'
  ])
  for (const entry of ['call/index', 'rpc/index', 'lib/utils', 'lib/errors', 'lib/schema']) {
    const file = path.join('..', '..', 'core', 'src', entry + '.js')
    const heavy = reached(file).filter((name) => !allowed.has(name))
    t.alike([...new Set(heavy)], [], entry)
  }
})
