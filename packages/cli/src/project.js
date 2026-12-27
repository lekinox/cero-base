import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import { spawn } from 'bare-subprocess'

import { read, write } from './files.js'
import { compare } from './pear.js'
import { appOf, linkOf } from './signing.js'

const LINK = /^pear:\/\/[a-z0-9]{52}$/
const VERSION = /^\d+\.\d+\.\d+$/
const PLATFORMS = { '.app': 'darwin', '.AppImage': 'linux', '.msix': 'win32' }

export class Project {
  constructor({ dir, pear, home }) {
    this.dir = dir
    this.home = home
    this.pear = pear
    this.manifest = path.join(dir, 'package.json')
    this.file = path.join(dir, 'pear.json')
    this.edits = path.join(home, 'edits.json')
    this.pkg = read(this.manifest)
    this.config = read(this.file) || {}
  }

  get name() {
    return this.pkg.productName || this.pkg.name
  }

  get multisig() {
    return this.config.multisig || null
  }

  get moving() {
    return this.config.cero?.next || null
  }

  get previous() {
    return this.config.cero?.previous || []
  }

  check(links) {
    if (!VERSION.test(this.pkg.version)) throw new Error('The version must look like 1.2.3')
    if (!links.includes(this.pkg.upgrade)) {
      throw new Error(`Set "upgrade" in package.json to ${links.at(-1)}`)
    }
  }

  async setup(keys, quorum) {
    const multisig = this.signers(keys, quorum, this.pkg.name)
    const link = await linkOf(this.pear, multisig)
    const { upgrade } = this.pkg
    if (upgrade !== link) {
      if (LINK.test(upgrade || '') && (await appOf(this.pear, upgrade))) {
        throw new Error('This app already updates from another link. Bring back its pear.json.')
      }
      if (await appOf(this.pear, link)) {
        throw new Error('Another app has this name and signers. Change "name" in package.json.')
      }
    }
    this.save({ multisig, upgrade: link })
  }

  async move(keys, quorum) {
    const { multisig, previous } = this
    const next = this.signers(keys, quorum, `${this.pkg.name}-${previous.length + 2}`)
    const same =
      next.quorum === multisig.quorum && `${next.publicKeys}` === `${multisig.publicKeys}`
    const upgrade = await linkOf(this.pear, same ? multisig : next)
    this.save({ multisig, upgrade, cero: { previous, ...(!same && { next }) } })
  }

  moved(from) {
    const { moving, previous, pkg } = this
    this.save({ multisig: moving, upgrade: pkg.upgrade, cero: { previous: [...previous, from] } })
  }

  signers(keys, quorum, namespace) {
    const publicKeys = [...new Set(keys)].sort()
    const total = publicKeys.length
    if (!Number.isInteger(quorum) || quorum < 1 || quorum > total) {
      throw new Error(`Choose from 1 to ${total}`)
    }
    return { publicKeys, namespace, quorum }
  }

  get edited() {
    return !!read(this.edits)?.[this.dir]
  }

  mark(edited) {
    if (edited !== this.edited) write(this.edits, { ...read(this.edits), [this.dir]: edited })
  }

  save({ upgrade, ...config }) {
    this.mark(true)
    this.config = { ...this.config, ...config }
    write(this.file, this.config)
    this.pkg = { ...read(this.manifest), upgrade }
    write(this.manifest, this.pkg)
  }

  async links(link) {
    const file = path.join(this.home, 'links.json')
    const all = read(file) || {}
    const saved = all[link]
    if (saved) {
      const apps = await Promise.all([saved.stage, saved.release].map((at) => appOf(this.pear, at)))
      if (apps.every((app) => !app || app.writable)) return saved
    }
    const touch = async () => (await this.pear('touch', []))('final').link
    const links = { stage: await touch(), release: await touch() }
    write(file, { ...all, [link]: links })
    return links
  }

  next(live) {
    const { version } = read(this.manifest)
    if (compare(version, live) > 0) return version
    const [major, minor, patch] = live.split('.').map(Number)
    return `${major}.${minor}.${patch + 1}`
  }

  raise(version) {
    this.pkg = { ...read(this.manifest), version }
    write(this.manifest, this.pkg)
  }

  async build() {
    const log = path.join(os.tmpdir(), `cero-${this.pkg.name.replace(/\W+/g, '-')}.log`)
    const fd = fs.openSync(log, 'w')
    const code = await new Promise((resolve, reject) => {
      const child = spawn('npm', ['run', 'make'], {
        cwd: this.dir,
        stdio: ['ignore', fd, fd],
        shell: os.platform() === 'win32'
      })
      child.on('error', reject)
      child.on('exit', resolve)
    }).finally(() => fs.closeSync(fd))
    if (code !== 0) throw new Error(`npm run make failed. See ${log}`)
  }

  async upload(signing) {
    const live = await signing.fresh()
    const { version } = this.pkg
    if (live && compare(version, live.version) <= 0) {
      throw new Error(`${live.version} is live. Raise the version first.`)
    }
    if (live && live.upgrade !== signing.link) {
      throw new Error('This app moved to other signers. Get its newest pear.json and package.json.')
    }
    const apps = this.apps()
    const missing = live?.targets.find((host) => !apps[host])
    if (missing) throw new Error(`${missing} is missing, and people already use it. Add it to out/`)

    const { stage, release } = await this.links(signing.link)
    const production = live?.verlink || signing.link.replace('pear://', 'pear://0.0.')
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cero-'))
    try {
      await this.pear('build', [
        `--package=${this.manifest}`,
        `--config=${this.file}`,
        `--target=${out}`,
        ...Object.entries(apps).map(([host, app]) => `--${host}-app=${app}`)
      ])
      const staged = await this.pear('stage', [stage, out])
      await this.pear('provision', [staged('addendum').verlink, release, production])
    } finally {
      fs.rmSync(out, { recursive: true, force: true })
    }

    const source = await signing.info(release)
    if (source?.version !== version) throw new Error('The upload is not this version')
    return { version, source: source.verlink }
  }

  apps() {
    const since = fs.statSync(this.manifest).mtimeMs
    const apps = {}
    for (const file of walk(path.join(this.dir, 'out'))) {
      const short = path.relative(this.dir, file)
      const ext = path.extname(file)
      const arch = short.match(/arm64|x64/)?.[0]
      if (path.basename(file, ext) !== this.name || !arch) continue
      if (fs.statSync(file).mtimeMs < since) {
        throw new Error(`${short} is older than package.json. Build it again or delete it.`)
      }
      apps[`${PLATFORMS[ext]}-${arch}`] = file
    }
    if (!Object.keys(apps).length) throw new Error(`No ${this.name} app in out/`)
    return apps
  }
}

function* walk(dir) {
  if (!fs.existsSync(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (PLATFORMS[path.extname(entry.name)]) yield file
    else if (entry.isDirectory()) yield* walk(file)
  }
}

export function findProject({ dir, home, pear }) {
  const pkg = read(path.join(dir, 'package.json'))
  return pkg && (pkg.productName || pkg.name) ? new Project({ dir, home, pear }) : null
}
