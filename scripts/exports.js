#!/usr/bin/env node

// What each package exports, entry point by entry point, against the list kept beside this file: a
// new public name is a change someone meant. `--write` saves the list as it is now.

import process from 'process'
import { readFileSync, writeFileSync } from 'fs'
import { dirname, resolve } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const file = resolve(root, 'scripts/exports.json')

const found = {}
for (const name of ['core', 'cero', 'tools']) {
  const dir = resolve(root, 'packages', name)
  const pkg = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'))
  for (const [entry, target] of Object.entries(pkg.exports)) {
    const path = typeof target === 'string' ? target : target.default
    if (!path?.endsWith('.js')) continue
    const mod = await import(pathToFileURL(resolve(dir, path)))
    found[pkg.name + entry.slice(1)] = Object.keys(mod).sort()
  }
}

if (process.argv.includes('--write')) {
  writeFileSync(file, JSON.stringify(found, null, 2) + '\n')
  process.exit(0)
}

const listed = JSON.parse(readFileSync(file, 'utf8'))
let changed = 0
for (const entry of new Set([...Object.keys(listed), ...Object.keys(found)])) {
  const now = found[entry] || []
  const was = listed[entry] || []
  const diff = [
    ...now.filter((n) => !was.includes(n)).map((n) => `+${n}`),
    ...was.filter((n) => !now.includes(n)).map((n) => `-${n}`)
  ]
  if (diff.length === 0) continue
  changed++
  console.error(`${entry}: ${diff.join(' ')}`)
}
if (changed) {
  console.error(
    'exports: changed. If it is meant, run `node scripts/exports.js --write` and commit the list'
  )
  process.exit(1)
}
console.log(`exports: ${Object.keys(found).length} entry points match the list`)
process.exit(0)
