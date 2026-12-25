import path from 'bare-path'
import { spawn } from 'bare-subprocess'
import { fileURLToPath } from 'bare-url'

import { compare } from './pear.js'

const NAME = '@cero-base/cli'
const here = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

export async function update(version, { npm = run, dir = here } = {}) {
  const root = await npm(['root', '-g'])
  if (path.join(root, NAME) !== dir) return null
  const latest = await npm(['view', NAME, 'version'])
  if (!/^\d+\.\d+\.\d+$/.test(latest) || compare(latest, version) <= 0) return null
  await npm(['install', '-g', '--ignore-scripts', `${NAME}@${latest}`])
  return latest
}

function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('npm', args, { stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.on('data', (data) => (out += data))
    child.on('error', reject)
    child.on('close', (code) =>
      code === 0 ? resolve(out.trim()) : reject(new Error('npm failed'))
    )
  })
}
