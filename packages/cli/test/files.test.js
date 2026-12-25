import test from 'brittle'
import fs from 'bare-fs'
import path from 'bare-path'

import { read, write } from '../src/files.js'

test('write: leaves only the whole file', async (t) => {
  const dir = await t.tmp()
  const file = path.join(dir, 'pear.json')
  write(file, { a: 1 })
  write(file, { a: 2 })
  t.alike(read(file), { a: 2 })
  t.alike(fs.readdirSync(dir), ['pear.json'])
})

test('read: names a damaged file, and gives null for none', async (t) => {
  const file = path.join(await t.tmp(), 'pear.json')
  t.is(read(file), null)
  fs.writeFileSync(file, '{"a":')
  t.exception(() => read(file), /pear.json is damaged/)
})
