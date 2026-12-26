import test from 'brittle'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import lib from 'hypercore-sign-lib'
import request from 'hypercore-signing-request'
import z32 from 'z32'

import { Keys } from '../src/keys.js'

async function makeRequest(keys) {
  const signer = {
    signature: 'ed25519',
    namespace: Buffer.alloc(32, 1),
    publicKey: fs.readFileSync(keys.public)
  }
  const core = {
    opened: true,
    core: { compat: false },
    manifest: { version: 1, hash: 'blake2b', quorum: 1, signers: [signer] },
    length: 1,
    fork: 0,
    treeHash: async () => Buffer.alloc(32, 3)
  }
  return z32.encode(await request.generate(core))
}

async function makeKeys(t) {
  const keys = new Keys(path.join(await t.tmp(), '.pear'))
  await keys.create('before')
  return keys
}

test('keys: makes one key, and never replaces it', async (t) => {
  const keys = new Keys(path.join(await t.tmp(), '.pear'))
  t.is(keys.key, null)
  const key = await keys.create('secret')
  t.is(keys.key, key)
  if (os.platform() !== 'win32') t.is(fs.statSync(keys.secret).mode & 0o777, 0o600)
  await t.exception(keys.create('other'), /already a key/)
  t.is(keys.key, key)
})

test('keys: does not own a key without its secret', async (t) => {
  const keys = await makeKeys(t)
  fs.rmSync(keys.secret)
  t.is(keys.key, null)
  await t.exception(keys.create('secret'), /already a key/)
})

test('keys: signs only with the right password', { timeout: 120000 }, async (t) => {
  const keys = await makeKeys(t)
  const code = await makeRequest(keys)
  const response = z32.decode(await keys.sign(code, 'before'))
  t.ok(lib.verify(response, z32.decode(code), fs.readFileSync(keys.public)))
  await t.exception(keys.sign(code, 'wrong'), /Wrong password/)
})

test('keys: a new password opens the same key', { timeout: 120000 }, async (t) => {
  const keys = await makeKeys(t)
  const { key } = keys
  const code = await makeRequest(keys)
  await keys.change('before', 'pässword 🔑')
  t.is(keys.key, key)
  const response = z32.decode(await keys.sign(code, 'pässword 🔑'))
  t.ok(lib.verify(response, z32.decode(code), fs.readFileSync(keys.public)))
  await t.exception(keys.check('before'), /Wrong password/)
  t.alike(fs.readdirSync(keys.dir).sort(), ['default', 'default.public'])
})

test('keys: a wrong old password changes nothing', { timeout: 120000 }, async (t) => {
  const keys = await makeKeys(t)
  const bytes = fs.readFileSync(keys.secret)
  await t.exception(keys.change('wrong', 'after'), /Wrong password/)
  await t.exception(keys.change('before', ''), /password is needed/)
  t.alike(fs.readFileSync(keys.secret), bytes)
  await t.execution(keys.check('before'))
})

test(
  'keys: refuses to change files that do not belong together',
  { timeout: 120000 },
  async (t) => {
    const keys = await makeKeys(t)
    fs.writeFileSync(keys.public, Buffer.alloc(32, 9))
    await t.exception(keys.change('before', 'after'), /do not belong together/)
  }
)
