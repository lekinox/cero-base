import os from 'bare-os'
import { spawn } from 'bare-subprocess'

const TOOLS = {
  darwin: [['pbcopy']],
  win32: [['clip']],
  linux: [['wl-copy'], ['xclip', '-selection', 'clipboard'], ['xsel', '--clipboard', '--input']]
}

export async function copy(text, tools = TOOLS[os.platform()] || []) {
  for (const [file, ...args] of tools) {
    if (await write(file, args, text).catch(() => false)) return true
  }
  return false
}

function write(file, args, text) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ['pipe', 'ignore', 'ignore'] })
    child.on('error', reject)
    child.on('exit', (code) => resolve(code === 0))
    child.stdin.on('error', () => {})
    child.stdin.end(text)
  })
}
