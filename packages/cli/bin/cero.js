#!/usr/bin/env node
import process from 'process'
import { fileURLToPath } from 'url'
import spawn from 'bare-runtime/spawn'

const main = fileURLToPath(new URL('../src/main.js', import.meta.url))

const child = spawn({
  args: [main, ...process.argv.slice(2)],
  stdio: ['inherit', 'inherit', 'inherit', 'pipe'],
  env: { ...process.env, CERO_LEFT: '1' },
  suppressSignals: true,
  forwardExitCode: true
})

for (const signal of ['SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal))
child.stdio[3].once('data', () => process.exit())
