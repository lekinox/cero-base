import test from 'brittle'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import hid from 'hypercore-id-encoding'

import { createKey, createSignature, publicKey } from '../src/keys.js'
import { makeTools } from './helpers/index.js'

const skip = os.platform() === 'win32'
const bytes = new Array(32).fill(7)
const encoded = hid.encode(new Uint8Array(bytes))

const list = (...keys) => `echo '${JSON.stringify({ tag: 'list', data: { keys } })}'`
const mine = { name: 'default', owned: true, publicKey: bytes }

test('publicKey: takes only the default key this computer owns', { skip }, async (t) => {
  await makeTools(t, { pear: list({ ...mine, owned: false }, { ...mine, name: 'other' }) })
  t.is(await publicKey(), null)
  await makeTools(t, { pear: list(mine) })
  t.is(await publicKey(), encoded)
})

test('createKey: makes a key when there is none', { skip }, async (t) => {
  const made = path.join(await t.tmp(), 'made')
  await makeTools(t, {
    pear: `[ "$3" = get ] && touch ${made}\n[ -f ${made} ] && ${list(mine)} || ${list()}`
  })
  t.is(await createKey(), encoded)
  t.ok(fs.existsSync(made))
})

test('createKey: fails when no key was made', { skip }, async (t) => {
  await makeTools(t, { pear: list() })
  await t.exception(createKey(), /No key/)
})

test('createSignature: gives the signature pear printed', { skip }, async (t) => {
  await makeTools(t, {
    pear: `echo "{\\"tag\\":\\"final\\",\\"data\\":{\\"response\\":\\"$4by$5\\"}}"`
  })
  t.is(await createSignature('request1'), 'request1bydefault')
})

test('createSignature: gives the reason pear printed', { skip }, async (t) => {
  await makeTools(t, { pear: `echo '{"tag":"error","data":{"message":"Wrong password"}}'` })
  await t.exception(createSignature('request1'), /Wrong password/)
})
