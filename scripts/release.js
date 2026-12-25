#!/usr/bin/env node

import { readFileSync, writeFileSync, existsSync } from 'fs'
import { execSync } from 'child_process'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')

const PACKAGES = ['packages/core', 'packages/cero', 'packages/tools', 'packages/cli']
const SCOPE = '@cero-base/'

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const bump = args.find((a) => ['patch', 'minor', 'major'].includes(a))

if (!bump) {
  console.error('Usage: node scripts/release.js <patch|minor|major> [--dry-run]')
  process.exit(1)
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function writeJson(path, data) {
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n')
}

function bumpVersion(version, type) {
  const [major, minor, patch] = version.split('.').map(Number)
  if (type === 'major') return `${major + 1}.0.0`
  if (type === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

function run(cmd, opts = {}) {
  console.log(`  $ ${cmd}`)
  if (!dryRun || opts.force) {
    return execSync(cmd, { cwd: root, stdio: 'inherit', ...opts })
  }
}

function exec(cmd) {
  return execSync(cmd, { cwd: root, encoding: 'utf8' }).trim()
}

function published(dir, version) {
  const name = readJson(resolve(root, dir, 'package.json')).name
  try {
    return exec(`npm view ${name}@${version} version 2>/dev/null`) === version
  } catch {
    return false
  }
}

// what CI ran on a commit: the suite on both runtimes, the types, the smoke install and the app
function checks(sha) {
  const repo = exec('git remote get-url origin')
    .replace(/^.*github\.com[:/]/, '')
    .replace(/\.git$/, '')
  const runs = `repos/${repo}/commits/${sha}/check-runs?per_page=100`
  return JSON.parse(exec(`gh api "${runs}" --jq "[.check_runs[] | {name, status, conclusion}]"`))
}

function generateChangelog(version) {
  const lastTag = exec('git describe --tags --abbrev=0 2>/dev/null || echo ""')
  const range = lastTag ? `${lastTag}..HEAD` : 'HEAD'
  const log = exec(`git log ${range} --pretty=format:"%s" --no-merges`)
  if (!log) return null

  const categories = {
    feat: { title: 'Features', items: [] },
    fix: { title: 'Bug Fixes', items: [] },
    refactor: { title: 'Refactoring', items: [] },
    perf: { title: 'Performance', items: [] },
    docs: { title: 'Documentation', items: [] },
    chore: { title: 'Chores', items: [] }
  }
  const other = []

  for (const line of log.split('\n')) {
    // subjects carry a leading emoji
    const match = line.replace(/^[^\w]+/, '').match(/^(\w+)(?:\(.+?\))?:\s*(.+)/)
    if (match && categories[match[1]]) {
      categories[match[1]].items.push(match[2])
    } else if (!line.startsWith('release:')) {
      other.push(line)
    }
  }

  const date = new Date().toISOString().split('T')[0]
  let md = `## ${version} (${date})\n\n`

  for (const cat of Object.values(categories)) {
    if (cat.items.length === 0) continue
    md += `### ${cat.title}\n\n`
    for (const item of cat.items) md += `- ${item}\n`
    md += '\n'
  }

  if (other.length > 0) {
    md += '### Other\n\n'
    for (const item of other) md += `- ${item}\n`
    md += '\n'
  }

  return md
}

const rootPkg = readJson(resolve(root, 'package.json'))
const current = rootPkg.version
// a rerun after a partial publish finishes the tagged release instead of cutting another
const resume = exec('git tag --points-at HEAD').split('\n').includes(`v${current}`)

// 0. Preflight — fail fast, before any mutation, on a real release.
if (!dryRun) {
  const dirty = exec('git status --porcelain')
  if (dirty) {
    console.error(
      '\n✗ working tree is not clean — commit or stash first so the release commit\n' +
        '  contains only the version bump:\n\n' +
        dirty +
        '\n'
    )
    process.exit(1)
  }
  const branch = exec('git rev-parse --abbrev-ref HEAD')
  if (branch !== 'main' && !args.includes('--any-branch')) {
    console.error(`\n✗ releasing from '${branch}' — merge to main first (or pass --any-branch)\n`)
    process.exit(1)
  }
  exec('git fetch origin')
  const behind = exec(`git rev-list --count HEAD..origin/${branch} 2>/dev/null || echo 0`)
  if (Number(behind) > 0) {
    console.error(`\n✗ ${branch} is ${behind} commit(s) behind origin — pull first\n`)
    process.exit(1)
  }
  const tagged = exec(`git tag --list v${current}`) === `v${current}`
  // a package added after the tag was never part of that release
  const shipped = tagged ? PACKAGES.filter((dir) => exec(`git ls-tree v${current} ${dir}`)) : []
  if (!resume && shipped.some((dir) => !published(dir, current))) {
    console.error(
      `\n✗ v${current} is tagged but only partly on npm — rerun with HEAD at v${current} to finish it\n`
    )
    process.exit(1)
  }
  // only the release commit of a resumed run may be missing from origin: CI ran on the rest
  const ahead = exec('git rev-list --count HEAD --not --remotes=origin')
  if (Number(ahead) > (resume ? 1 : 0)) {
    console.error(`\n✗ ${ahead} commit(s) are not on origin — push and let CI pass first\n`)
    process.exit(1)
  }
  try {
    console.log(`  npm user: ${exec('npm whoami')}`)
  } catch {
    console.error('\n✗ not authenticated to npm — run `npm login` before releasing\n')
    process.exit(1)
  }
  // CI's word on the commit is the gate: the suite is not run again here. A resumed run is past it
  if (!resume) {
    let runs = null
    try {
      runs = checks(exec('git rev-parse HEAD'))
    } catch {
      console.error('\n✗ could not read CI for this commit — is `gh` installed and logged in?\n')
      process.exit(1)
    }
    const red = runs.filter((run) => run.conclusion !== 'success')
    if (runs.length === 0 || red.length > 0) {
      const list = red.map((run) => `  ${run.name}: ${run.conclusion || run.status}`).join('\n')
      console.error(
        `\n✗ CI is not green on this commit — wait for it, or fix it first:\n\n${list || '  no check ran'}\n`
      )
      process.exit(1)
    }
    console.log(`  CI: ${runs.length} checks passed`)
  }
}

if (resume) {
  console.log(`\nResuming v${current}${dryRun ? ' [dry run]' : ''}\n`)
  publish(current)
  process.exit(0)
}

// 1. Read current version
const next = bumpVersion(current, bump)

console.log(`\nReleasing ${current} → ${next} (${bump})${dryRun ? ' [dry run]' : ''}\n`)

// 2. Update root version
rootPkg.version = next
console.log(`  root: ${current} → ${next}`)
if (!dryRun) writeJson(resolve(root, 'package.json'), rootPkg)

// 3. Update each package version + internal deps
for (const dir of PACKAGES) {
  const pkgPath = resolve(root, dir, 'package.json')
  const pkg = readJson(pkgPath)
  const old = pkg.version
  pkg.version = next

  for (const depType of ['dependencies', 'peerDependencies']) {
    if (!pkg[depType]) continue
    for (const dep of Object.keys(pkg[depType])) {
      if (dep.startsWith(SCOPE)) {
        pkg[depType][dep] = `^${next}`
      }
    }
  }

  console.log(`  ${pkg.name}: ${old} → ${next}`)
  if (!dryRun) writeJson(pkgPath, pkg)
}

// 4. Generate changelog; notes written ahead under `## <next> (Unreleased)` are dated and kept instead
console.log('\nGenerating changelog...')
const changelogPath = resolve(root, 'CHANGELOG.md')
const written = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : ''
const unreleased = `## ${next} (Unreleased)`
const entry = written.includes(unreleased) ? null : generateChangelog(next)
if (!entry && written.includes(unreleased)) {
  const dated = written.replace(
    unreleased,
    `## ${next} (${new Date().toISOString().split('T')[0]})`
  )
  if (!dryRun) writeFileSync(changelogPath, dated)
  console.log(`  Dated the written ${next} notes`)
} else if (entry) {
  if (dryRun) {
    console.log(entry)
  } else {
    const header = '# Changelog\n\n'
    const body = written.startsWith(header) ? written.slice(header.length) : written
    writeFileSync(changelogPath, header + entry + body)
    console.log('  Updated CHANGELOG.md')
  }
} else {
  console.log('  No commits to include')
}

// 5. Sync lockfile + regenerate types BEFORE the release commit
console.log('\nSyncing lockfile...')
run('npm install --package-lock-only')

console.log('\nRegenerating types...')
run('npm run build:types --workspaces --if-present')

// 6. Format + smoke: the suite ran in CI on this commit, the release commit only bumps versions
console.log('\nFormatting...')
run('npm run format')

console.log('\nSmoke-testing a clean-room install...')
run('node scripts/smoke-install.js', { force: true })

// 7. Git commit + tag
console.log('\nCommitting...')
const files = PACKAGES.flatMap((dir) => [`${dir}/package.json`, `${dir}/types`])
const changed = files.filter((file) => existsSync(resolve(root, file)))
run(`git add package.json package-lock.json CHANGELOG.md ${changed.join(' ')}`)
run(`git commit -m "release: v${next}"`)
// what the run changed and the commit left out would be published without being committed
const left = dryRun ? '' : exec('git status --porcelain --untracked-files=no')
if (left) {
  console.error(
    `\n✗ the release commit left these out, nothing is tagged or published:\n\n${left}\n`
  )
  process.exit(1)
}
run(`git tag v${next}`)

publish(next)

// 8. Publish to npm (local) — skip-if-published so a partial publish
// (network death between packages) is recoverable by re-running.
function publish(version) {
  console.log('\nPublishing...')
  for (const dir of PACKAGES) {
    const name = readJson(resolve(root, dir, 'package.json')).name
    if (published(dir, version)) {
      console.log(`  ${name}@${version} already on npm — skipping`)
      continue
    }
    run(`npm publish -w ${dir}`)
  }

  // 9. Push
  console.log('\nPushing...')
  run(`git push && git push origin v${version}`)

  console.log(`\n✓ Released v${version}${dryRun ? ' (dry run — nothing published or pushed)' : ''}`)
}
