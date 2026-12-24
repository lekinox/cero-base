#!/usr/bin/env node

// writes the skill's references from docs/: the nav line goes, links outside the skill become text,
// and a link to a file of the repo keeps its path
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'fs'
import { resolve, dirname, relative } from 'path'
import { fileURLToPath } from 'url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const docs = resolve(root, 'docs')
const refs = resolve(root, 'skills/cero/references')

const files = readdirSync(refs).filter((f) => existsSync(resolve(docs, f)))

for (const f of files) {
  const md = readFileSync(resolve(docs, f), 'utf8')
    .replace(/^\[Docs\]\(README\.md\).*\n\n/m, '')
    .replace(/\[([^\]]+)\]\(([\w./-]+)(#[^)]*)?\)/g, (link, text, file) => {
      if (files.includes(file)) return link
      return file.endsWith('.md') ? text : `${text} (\`${relative(root, resolve(docs, file))}\`)`
    })
  writeFileSync(resolve(refs, f), md)
}
