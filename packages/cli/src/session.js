import path from 'bare-path'

import { write } from './files.js'
import { compare } from './pear.js'
import { Signing, linkOf, toLink } from './signing.js'

const COPIES = 2
const LINK = /^pear:\/\/[a-z0-9]{52}$/

export class Session {
  constructor({ room, project = null, pear, keys = null, seeds, dir }) {
    this.room = room
    this.project = project
    this.pear = pear
    this.keys = keys
    this.seeds = seeds
    this.dir = dir
    this.signing = null
    this.next = null
    this.opened = ''
    this.signatures = []
    this.syncing = null
    this.stale = false
  }

  get key() {
    return this.keys?.key || null
  }

  get owner() {
    return !!this.project && this.room.owner
  }

  get live() {
    return this.room.live
  }

  get title() {
    return this.project?.name || this.room.title
  }

  get release() {
    return this.room.latest
  }

  get quorum() {
    return this.room.config?.quorum || 0
  }

  get peers() {
    return this.release ? this.seeds.peers(toLink(this.release.source)) : 0
  }

  get signer() {
    return !!this.key && !!this.room.config?.publicKeys.includes(this.key)
  }

  get shown() {
    if (!this.room.config) return ''
    const { publicKeys, namespace, quorum, next } = this.room.config
    return JSON.stringify([publicKeys, namespace, quorum, next])
  }

  get joinable() {
    return !!this.signing && !(this.key && this.room.has(this.key))
  }

  get unchecked() {
    return !!this.signing?.unsure
  }

  get signed() {
    return !!this.release && this.room.signatures(this.release).some(({ id }) => this.mine(id))
  }

  get step() {
    if (!this.signing) return this.key && this.room.has(this.key) ? 'setup' : 'key'
    const { release, live, owner } = this
    if (owner && live && compare(this.project.pkg.version, live.version) <= 0) return 'live'
    const current = release && (!owner || release.version === this.project.pkg.version)
    if (!current || release.live) return owner && !current ? 'build' : 'live'
    if (!release.request) return 'request'
    if (this.signatures.length >= this.quorum) return 'publish'
    return 'sign'
  }

  mine(id) {
    return id.split('/').pop() === this.room.me.id
  }

  get status() {
    const { release, step, live } = this
    if (this.room.removed) return { text: 'you were removed', mine: true }
    if (step === 'key') return { text: 'no signing key yet' }
    if (step === 'setup' && !this.owner) return { text: 'waiting for the owner' }
    if (step === 'request') return { text: `copying ${release.version}` }
    if (step === 'sign' && this.signer && !this.signed) {
      return { text: 'your signature is needed', mine: true }
    }
    if (step === 'sign') return { text: this.waiting }
    if (step === 'publish') return { text: 'ready to publish', mine: this.room.owner }
    if (this.owner) {
      const missing = COPIES - this.room.others.length
      if (missing < 1) return { text: 'ready to release' }
      return { text: `needs ${missing} more ${missing === 1 ? 'member' : 'members'} to release` }
    }
    return { text: live ? 'up to date' : 'waiting for the first release' }
  }

  get waiting() {
    const { quorum, room, signatures } = this
    const by = room.signatures(this.release).map(({ id }) => id.split('/').pop())
    const signed = room.keys.filter(({ id }) => by.includes(id)).map(({ key }) => key)
    const left = room.config.publicKeys.filter((key) => !signed.includes(key))
    if (left.length === quorum - signatures.length) {
      return `waiting for ${left.map((key) => room.holders(key)).join(', ')}`
    }
    return `${signatures.length} of ${quorum} signed`
  }

  async attach(project) {
    this.project = project
    this.opened = ''
    try {
      await this.ready()
    } catch (err) {
      this.project = null
      throw err
    }
  }

  async ready() {
    await this.sync()
    this.settle().catch(noop)
  }

  async settle() {
    if (!this.owner || !this.signing) return
    const app = await this.signing.fresh()
    if (app && compare(app.version, this.live?.version || '0.0.0') > 0) {
      await this.room.release({ version: app.version, source: app.verlink, live: true })
    }
    if (!this.project.moving || !this.next || app?.upgrade !== this.next) return
    this.project.moved(this.signing.link)
    await this.configure()
    await this.sync()
  }

  sync() {
    this.stale = true
    this.syncing ||= this.drain().finally(() => (this.syncing = null))
    return this.syncing
  }

  async drain() {
    while (this.stale) {
      this.stale = false
      await this.refresh()
    }
  }

  async refresh() {
    if (this.owner && this.project.multisig && this.outdated) await this.configure()
    if (this.room.config) await this.open()
    const release = this.release
    if (!release?.request || release.live) this.signatures = []
    else this.signatures = await this.signing.collect(release, this.room.signatures(release))
    this.seed()
  }

  async open() {
    const { publicKeys, namespace, quorum, next } = this.room.config
    const opened = this.shown
    if (opened === this.opened) return
    this.opened = ''
    const config = path.join(this.dir, `${this.room.room.id}.json`)
    write(config, { multisig: { publicKeys, namespace, quorum } })
    const signing = new Signing({ config, pear: this.pear })
    await signing.ready()
    const link = next ? await linkOf(this.pear, next) : null
    if (this.owner) this.project.check([signing.link, link].filter(Boolean))
    this.signing = signing
    this.next = link
    this.opened = opened
  }

  get outdated() {
    const wanted = this.settings
    return Object.keys(wanted).some(
      (name) => JSON.stringify(wanted[name]) !== JSON.stringify(this.room.config?.[name] ?? null)
    )
  }

  get settings() {
    const { multisig, moving, previous } = this.project
    const { publicKeys, namespace, quorum } = multisig
    return { publicKeys, namespace, quorum, next: moving, previous }
  }

  configure() {
    return this.room.setConfig(this.settings)
  }

  async setup(keys, quorum) {
    if (this.live) {
      await this.project.move(keys, quorum)
      this.project.raise(this.project.next(this.live.version))
    } else {
      await this.project.setup(keys, quorum)
    }
    await this.configure()
    await this.sync()
  }

  async upload() {
    await this.settle()
    const release = await this.project.upload(this.signing)
    await this.room.release(release)
  }

  async request() {
    const { version, source } = this.release
    const request = await this.signing.request(source)
    await this.room.release({ version, source, request })
  }

  async check(release = this.release, shown = this.shown) {
    const [app] = await Promise.all([this.signing.info(release.source), this.signing.fresh()])
    if (!app) throw new Error('Nobody online has this release')
    if (app.version !== release.version) throw new Error('This is not the version it says')
    if (shown !== this.opened || shown !== this.shown) {
      throw new Error('Who signs just changed. Look again before you sign')
    }
    if (![this.signing.link, this.next].includes(app.upgrade)) {
      throw new Error('Do not sign. This release would move the app to an unknown link')
    }
    await this.signing.verify(release)
  }

  async sign(signature, release = this.release) {
    await this.signing.verify(release, [signature])
    await this.room.sign(release, signature)
    await this.sync()
  }

  async publish() {
    await this.settle()
    if (this.release.live) return
    const { version, source, request } = this.release
    await this.signing.publish(this.release, this.signatures.slice(0, this.quorum), this.quorum)
    await this.room.release({ version, source, request, live: true })
    await this.settle()
  }

  seed() {
    const { config, room } = this.room
    const links = [
      this.release && toLink(this.release.source),
      this.signing?.link,
      ...(config?.previous || [])
    ]
    const valid = links.filter((link) => LINK.test(link))
    this.seeds.keep(room.id, valid, () => this.room.onchange())
  }
}

function noop() {}
