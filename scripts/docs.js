#!/usr/bin/env node

// fails when a doc names API the source no longer has: imports, facade verbs, methods of core objects
import { existsSync, readFileSync, readdirSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

import { cero } from '@cero-base/cero'
import { cero as client } from '@cero-base/cero/client'
import { Database } from '@cero-base/core/database'
import { Pairing } from '@cero-base/core/pairing'
import { Mailbox } from '@cero-base/core/mailbox'
import { Network } from '@cero-base/core/network'
import { Identity } from '@cero-base/core/identity'
import { Invite } from '@cero-base/core/invite'
import { Call } from '@cero-base/core/call'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const files = [
  ...readdirSync(resolve(root, 'docs'))
    .filter((f) => f.endsWith('.md') && f !== 'CLAUDE.md')
    .map((f) => `docs/${f}`),
  'skills/cero/SKILL.md',
  'skills/cero/references/testing.md',
  'README.md',
  ...['packages', 'example', 'services'].flatMap((dir) =>
    readdirSync(resolve(root, dir))
      .map((name) => `${dir}/${name}/README.md`)
      .filter((file) => existsSync(resolve(root, file)))
  )
]

// a core doc names objects by these variables; everywhere else a context has no methods
const CORE = {
  db: Database.prototype,
  room: Database.prototype,
  pairing: Pairing.prototype,
  mailbox: Mailbox.prototype,
  net: Network.prototype,
  network: Network.prototype,
  identity: Identity.prototype,
  call: Call.prototype,
  Database,
  Pairing,
  Mailbox,
  Network,
  Identity,
  Invite,
  Call
}
const CONTEXTS = new Set(['me', 'room', 'client'])

const problems = []

const sheet = readFileSync(resolve(root, 'docs/cheatsheet.md'), 'utf8')
for (const [name, api] of [
  ['cero', cero],
  ['cero.calls', cero.calls]
]) {
  for (const [verb, value] of Object.entries(api)) {
    if (typeof value === 'function' && !sheet.includes(`${name}.${verb}(`)) {
      problems.push(`docs/cheatsheet.md: missing ${name}.${verb}()`)
    }
  }
}

for (const file of files) {
  const text = readFileSync(resolve(root, file), 'utf8')
  const core = file === 'docs/core.md' || file === 'packages/core/README.md'
  for (const [n, line] of text.split('\n').entries()) {
    const at = `${file}:${n + 1}`
    for (const [, task, app] of line.matchAll(
      /npm run ([\w:-]+) (?:-w|--workspace) (chat-[\w-]+)/g
    )) {
      const manifest = resolve(root, 'example', app, 'package.json')
      if (!existsSync(manifest) || !JSON.parse(readFileSync(manifest, 'utf8')).scripts?.[task]) {
        problems.push(`${at}: ${app} has no npm script '${task}'`)
      }
    }
    for (const [, names, from] of line.matchAll(
      /import \{([^}]+)\} from '(@cero-base\/[\w/-]+)'/g
    )) {
      const mod = await import(from).catch(() => null)
      if (!mod) problems.push(`${at}: '${from}' does not resolve`)
      for (const name of names.split(',').map((s) => s.trim().split(/\s+as\s+/)[0])) {
        if (mod && name && !(name in mod)) problems.push(`${at}: '${from}' exports no '${name}'`)
      }
    }
    for (const [, group, verb] of line.matchAll(/\bcero\.(calls\.)?(\w+)\(/g)) {
      const from = group ? [cero.calls, client.calls] : [cero, client]
      if (!from.some((api) => typeof api[verb] === 'function')) {
        problems.push(`${at}: cero.${group ?? ''}${verb} does not exist`)
      }
    }
    for (const [, name, method] of line.matchAll(/(?<![\w.])(\w+)\.(\w+)\(/g)) {
      if (core && CORE[name] && !(method in CORE[name])) {
        problems.push(`${at}: ${name}.${method}() does not exist`)
      } else if (!core && CONTEXTS.has(name)) {
        problems.push(
          `${at}: ${name}.${method}() — a context has no methods, use cero.${method}(${name})`
        )
      }
    }
  }
}

// every js block parses as written, imports and exports aside, and every link lands
const AsyncFunction = (async () => {}).constructor
const slug = (h) =>
  h
    .toLowerCase()
    .replace(/[^\w\- ]/g, '')
    .replace(/ /g, '-')
const anchors = (file) =>
  new Set(
    readFileSync(resolve(root, file), 'utf8')
      .split('\n')
      .filter((l) => /^#{1,6} /.test(l))
      .map((l) => slug(l.replace(/^#+ /, '')))
  )

for (const file of files) {
  const text = readFileSync(resolve(root, file), 'utf8')
  for (const [block, code] of text.matchAll(/```js\n([\s\S]*?)```/g)) {
    const line = text.slice(0, text.indexOf(block)).split('\n').length
    const body = code.replace(/^import .*$/gm, '').replace(/^export (default )?/gm, '')
    try {
      new AsyncFunction(body)
    } catch (err) {
      problems.push(`${file}:${line}: the block does not parse: ${err.message}`)
    }
  }
  const prose = text.replace(/```[\s\S]*?```/g, '')
  for (const [, target, hash] of prose.matchAll(/\]\(([\w./-]*)(?:#([\w-]+))?\)/g)) {
    const to = target ? resolve(root, dirname(file), target) : file
    if (target && !existsSync(to)) {
      problems.push(`${file}: links to ${target}, which does not exist`)
    } else if (hash && !anchors(to).has(hash)) {
      problems.push(`${file}: links to ${to}#${hash}, no such heading`)
    }
  }
}

for (const p of problems) console.error(p)
if (problems.length) {
  console.error(`\n${problems.length} doc problem(s)`)
  process.exit(1)
}
console.log(`docs: ${files.length} files match the source`)
