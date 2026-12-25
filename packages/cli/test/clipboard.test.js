import test from 'brittle'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'

import { copy } from '../src/clipboard.js'
import { makeTools } from './helpers/index.js'

const skip = os.platform() === 'win32'

test('copy: tries the next tool when the first is missing', { skip }, async (t) => {
  const dir = await makeTools(t, { works: 'cat > "$1"' })
  const out = path.join(dir, 'out')
  const tools = [[path.join(dir, 'missing')], [path.join(dir, 'works'), out]]
  t.is(await copy('hello', tools).catch(message), true)
  t.is(fs.existsSync(out) && fs.readFileSync(out, 'utf8'), 'hello')
})

test('copy: gives false when every tool fails', { skip }, async (t) => {
  const dir = await makeTools(t, { fails: 'exit 1' })
  const tools = [[path.join(dir, 'missing')], [path.join(dir, 'fails')]]
  t.is(await copy('hello', tools).catch(message), false)
  t.is(await copy('hello', []), false)
})

test('copy: the exact bytes arrive', { skip }, async (t) => {
  const dir = await makeTools(t, { works: 'cat > "$1"' })
  const out = path.join(dir, 'out')
  const text = `$(id) "é" 🍐 'x'\n${'long '.repeat(50000)}`
  await copy(text, [[path.join(dir, 'works'), out]])
  t.is(fs.readFileSync(out, 'utf8'), text)
})

const message = (err) => err.message
