import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import hid from 'hypercore-id-encoding'

import { pear, terminal } from './pear.js'

const NAME = 'default'
const CLEAR = '\x1b[2J\x1b[H'

export async function publicKey() {
  const { keys } = (await pear('multisig keys list'))('list')
  const key = keys.find(({ name, owned }) => name === NAME && owned)
  return key ? hid.encode(new Uint8Array(key.publicKey)) : null
}

export async function createKey() {
  const key = await publicKey()
  if (key) return key
  console.log('\n  Choose a password for your signing key. Nobody can recover it.\n')
  await terminal('pear', ['multisig', 'keys', 'get', NAME])
  const created = await publicKey()
  if (!created) throw new Error('No key was made')
  return created
}

export async function createSignature(request) {
  const args = ['multisig', 'sign', '--json', request, NAME]
  if (os.platform() === 'win32') throw new Error('Windows cannot sign here. Run cero manual')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cero-'))
  const log = path.join(dir, 'signature')
  try {
    console.log('\n  The password of your signing key\n')
    const record =
      os.platform() === 'darwin'
        ? ['-q', log, 'pear', ...args]
        : ['-qec', ['pear', ...args].join(' '), log]
    await terminal('script', record)
    console.log(`${CLEAR}\n  Saving your signature…`)
    const text = fs.readFileSync(log, 'utf8')
    const signature = text.match(/"response":"([a-z0-9]+)"/)?.[1]
    if (signature) return signature
    throw new Error(text.match(/"message":"([^"\\]+)/)?.[1] || 'Not signed')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
