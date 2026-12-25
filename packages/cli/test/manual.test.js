import test from 'brittle'
import fs from 'bare-fs'
import { fileURLToPath } from 'bare-url'

import { manual } from '../src/manual.js'
import { toLink } from './helpers/index.js'

test('manual: prints every step with the links and the quorum of the app', (t) => {
  const [stage, release, link] = ['stage', 'release', 'live'].map(toLink)
  const config = { multisig: { quorum: 3 } }
  const text = manual({ config, name: 'Chat', link, links: { stage, release } })
  t.ok(text.includes(`pear stage ${stage}`))
  t.ok(text.includes(`pear seed ${release}`))
  t.ok(text.includes(`pear info ${link}`))
  t.ok(text.includes('3 signers'))
  t.ok(text.includes('commit <verlink> <request> <signature> <signature> <signature>'))
})

test('manual: the way to it never loads cero', (t) => {
  const seen = imports(new URL('../src/main.js', import.meta.url))
  t.ok([...seen].some((name) => name.endsWith('/manual.js')))
  t.absent([...seen].some((name) => name.startsWith('@cero-base/')))
})

function imports(url, seen = new Set()) {
  const source = fs.readFileSync(fileURLToPath(url), 'utf8')
  for (const [, name] of source.matchAll(/^(?:import|export|\}) ?.*?['"]([^'"]+)['"]$/gm)) {
    const next = name.startsWith('.') ? new URL(name, url) : null
    if (seen.has(next?.href || name)) continue
    seen.add(next?.href || name)
    if (next) imports(next, seen)
  }
  return seen
}
