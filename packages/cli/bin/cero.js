#!/usr/bin/env node
import process from 'process'
import { fileURLToPath } from 'url'
import spawn from 'bare-runtime/spawn'

const main = fileURLToPath(new URL('../src/main.js', import.meta.url))

const child = spawn({
  args: [main, ...process.argv.slice(2)],
  stdio: 'inherit',
  suppressSignals: true,
  forwardExitCode: true
})

for (const signal of ['SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal))
