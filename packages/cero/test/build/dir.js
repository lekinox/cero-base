import { mkdtempSync, rmSync } from 'fs'
import { dirname, join } from 'path'
import process from 'process'
import { fileURLToPath } from 'url'

// Keep generated imports inside the package, even when Node and Bare run together.
const fixtures = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures')

export function buildDir() {
  const dir = mkdtempSync(join(fixtures, '.build-'))
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }))
  return dir
}
