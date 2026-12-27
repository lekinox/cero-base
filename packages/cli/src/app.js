import tui from 'bare-tui'

import { copy } from './clipboard.js'
import {
  bold,
  clean,
  dim,
  field,
  fit,
  header,
  ice,
  keys,
  page,
  place,
  red,
  typed
} from './screen.js'

const { spinner, batch, quit, tick } = tui
const RETRY = 5000
const LOCKED = ['Publishing']
const WORKING = ['Building', 'Uploading']

export class App {
  constructor({ session, keys, retry = RETRY, notice = '' }) {
    this.session = session
    this.keys = keys
    this.retry = retry
    this.notice = notice
    this.width = 60
    this.spinner = spinner.create({ frames: spinner.dots })
    this.input = null
    this.asking = null
    this.signing = null
    this.back = false
    this.quit = false
    this.invite = null
    this.copied = false
    this.choices = null
    this.chosen = null
    this.at = 0
    this.current = null
    this.choosing = false
    this.pending = null
    this.running = null
    this.auto = new Set()
    this.seen = ''
    this.busy = ''
    this.error = ''
  }

  init() {
    this.back = false
    return batch(this.spinner.init(), this.busy ? null : this.next())
  }

  update(msg) {
    if (msg.type === 'spinner.tick') return [this, this.spinner.update(msg)[1]]
    if (msg.type === 'resize') this.width = fit(msg.width)
    if (msg.type === 'notice') this.notice = msg.text
    if (msg.type === 'changed') return [this, this.sync()]
    if (msg.type === 'synced') return [this, this.synced()]
    if (msg.type === 'checked') return [this, this.sign(msg.release)]
    if (msg.type === 'invite') this.invite = msg.text
    if (msg.type === 'copied') return [this, this.shared(msg.ok)]
    if (msg.type === 'uncopied') this.copied = false
    if (msg.type === 'finished') return [this, this.finish(msg.error)]
    if (msg.type === 'key') return [this, this.press(msg)]
    return [this, null]
  }

  sync() {
    return async () => {
      await this.session.sync().catch(noop)
      return { type: 'synced' }
    }
  }

  synced() {
    if (this.session.unchecked) return tick(this.retry, () => ({ type: 'changed' }))
    return this.busy ? null : this.next()
  }

  next() {
    if (this.asking) return null
    const { owner, step } = this.session
    if (owner && step === 'request') {
      return this.run('Waiting for 2 other computers', () => this.session.request())
    }
    const ready = this.auto.delete(step) && this.menu.some(({ name }) => name === step)
    return ready ? this.start(step) : null
  }

  finish(error) {
    const waiting = this.session.owner && this.session.step === 'request'
    if (error && waiting) return tick(this.retry, () => this.attempt(() => this.session.request()))
    this.busy = ''
    this.error = error ? error.message : ''
    if (error?.code === 'WRONG_PASSWORD') return this.sign(this.signing)
    if (error) this.auto.clear()
    return error ? null : this.next()
  }

  press(msg) {
    if (this.invite) return this.sharing(msg)
    if (msg.is('ctrl+c')) return this.leaveAll()
    if (msg.is('esc', 'alt+escape')) return this.goBack()
    if (this.asking) return msg.is('enter') ? this.answer() : this.type(msg)
    if (msg.is('enter')) return this.enter()
    if (this.choosing) this.input.update(msg)
    else if (this.chosen) this.mark(msg)
    else this.move(msg)
    return null
  }

  leaveAll() {
    if (LOCKED.includes(this.busy)) return null
    this.quit = true
    return quit
  }

  goBack() {
    if (this.asking) {
      this.asking = null
      return this.next()
    }
    if (this.chosen) return this.stop()
    if (this.busy) return null
    this.back = true
    return quit
  }

  type(msg) {
    this.input.update(msg)
    return null
  }

  prompt(text, done, note = '') {
    this.input = typed({ secret: true })
    this.asking = { text, done, note }
    return null
  }

  answer() {
    const { value } = this.input
    if (!value) return null
    const { done } = this.asking
    this.asking = null
    this.input = null
    this.error = ''
    return done(value)
  }

  move(msg) {
    const names = this.menu.map(({ name }) => name)
    const at = names.indexOf(this.selected?.name)
    if (msg.is('up')) this.current = names[Math.max(0, at - 1)]
    if (msg.is('down')) this.current = names[Math.min(names.length - 1, at + 1)]
  }

  enter() {
    if (this.chosen) return this.choose()
    const { selected } = this
    if (!selected) return null
    this.error = ''
    this.notice = ''
    this.current = null
    this.seen = this.session.shown
    return this.start(selected.name)
  }

  get selected() {
    const { menu } = this
    return menu.find(({ name }) => name === this.current) || menu[0]
  }

  get menu() {
    const { step, owner, signer, signed, joinable, project, release, room } = this.session
    const invite = { name: 'invite', text: 'Invite someone' }
    if (this.busy) return owner && !LOCKED.includes(this.busy) ? [invite] : []
    const items = []
    if (step === 'key') items.push({ name: 'key', text: 'Create your signing key' })
    if (step === 'sign' && signer && !signed) {
      items.push({ name: 'sign', text: `Sign ${clean(release.version)}` })
    }
    if (joinable) items.push({ name: 'key', text: 'Become a signer' })
    if (!owner) return items
    if (step === 'setup' && room.keys.length === 1) {
      return [invite, { name: 'signers', text: 'Only I sign' }]
    }
    if (step === 'setup') items.push({ name: 'signers', text: 'Choose who signs' })
    if (step === 'publish') items.push({ name: 'publish', text: `Publish ${release.version}` })
    if (step === 'build' || step === 'live') {
      const version = step === 'live' ? this.version : project.pkg.version
      items.push({ name: 'release', text: `Release ${clean(version)}` })
      items.push({ name: 'signers', text: 'Change who signs' })
    }
    return [...items, invite]
  }

  start(name) {
    if (name === 'key') return this.makeKey()
    if (name === 'signers') return this.pick()
    if (name === 'invite') return this.share()
    if (name === 'release') return this.release()
    if (name === 'sign') return this.look()
    return this.run('Publishing', () => this.session.publish())
  }

  release() {
    const { session } = this
    if (session.step === 'live') session.project.raise(this.version)
    this.auto = new Set(['sign', 'publish'])
    return this.run('Building', async () => {
      await session.project.build()
      this.busy = 'Uploading'
      await session.upload()
    })
  }

  look() {
    const { session } = this
    const { release } = session
    this.busy = 'Checking the release'
    return async () => {
      const result = await this.attempt(() => session.check(release, this.seen))
      return result.error ? result : { type: 'checked', release }
    }
  }

  sign(release) {
    this.busy = ''
    this.signing = release
    return this.prompt(`Password to sign ${clean(release.version)}`, (password) =>
      this.run('Signing', async () => {
        const signature = await this.keys.sign(release.request, password)
        await this.session.sign(signature, release)
      })
    )
  }

  makeKey() {
    const { key } = this.keys
    if (key) return this.run('Adding your key', () => this.session.room.addKey(key))
    return this.prompt(
      'Choose a password to sign with',
      (first) => this.prompt('Type it again', (again) => this.createKey(first, again)),
      'It cannot be recovered'
    )
  }

  createKey(first, again) {
    if (first !== again) {
      this.error = 'They are not the same'
      return this.makeKey()
    }
    return this.run('Making your key', async () => {
      await this.session.room.addKey(await this.keys.create(first))
      this.notice = 'Keep a copy of ~/.pear. Without it you cannot sign'
    })
  }

  pick() {
    this.choices = this.session.room.keys
    this.chosen = new Set(this.choices.map(({ key }) => key))
    this.at = 0
    const alone = this.session.step === 'setup' && this.choices.length === 1
    return alone ? this.choose() : null
  }

  stop() {
    this.choices = this.chosen = null
    this.choosing = false
    return null
  }

  mark(msg) {
    if (msg.is('up')) this.at = Math.max(0, this.at - 1)
    if (msg.is('down')) this.at = Math.min(this.choices.length - 1, this.at + 1)
    if (!msg.is('space')) return
    this.error = ''
    const { key } = this.choices[this.at]
    if (!this.chosen.delete(key)) this.chosen.add(key)
  }

  get picked() {
    return this.choices.map(({ key }) => key).filter((key) => this.chosen.has(key))
  }

  choose() {
    this.error = ''
    const keys = this.picked
    const total = keys.length
    if (!total) {
      this.error = 'Choose at least one'
      return null
    }
    if (!this.choosing && total > 1) {
      this.choosing = true
      this.input = typed({ placeholder: String(Math.floor(total / 2) + 1) })
      return null
    }
    const quorum = total > 1 ? Number(this.input.value || this.input.placeholder) : 1
    if (!(Number.isInteger(quorum) && quorum > 0 && quorum <= total)) {
      this.error = `From 1 to ${total}`
      return null
    }
    this.stop()
    return this.run('Setting up', () => this.session.setup(keys, quorum))
  }

  share() {
    return async () => {
      try {
        return { type: 'invite', text: await this.session.room.invite() }
      } catch (error) {
        return { type: 'finished', error }
      }
    }
  }

  sharing(msg) {
    if (msg.is('ctrl+c')) return this.leaveAll()
    if (msg.is('esc', 'alt+escape', 'enter')) this.invite = null
    if (!msg.is('c')) return null
    return async () => ({ type: 'copied', ok: await copy(command(this.invite)) })
  }

  shared(ok) {
    this.copied = ok
    if (ok) return tick(this.retry, () => ({ type: 'uncopied' }))
    const text = command(this.invite)
    return this.outside('Printing the invite', async () => console.log(`\n${text}\n`))
  }

  outside(busy, work) {
    this.busy = busy
    this.pending = () => this.attempt(work)
    return quit
  }

  leave() {
    const work = this.pending
    this.pending = null
    return work?.()
  }

  run(busy, work) {
    this.busy = busy
    return () => {
      const running = this.attempt(work)
      if (LOCKED.includes(busy)) this.running = running
      return running
    }
  }

  async attempt(work) {
    try {
      await work()
      return { type: 'finished' }
    } catch (error) {
      return { type: 'finished', error }
    }
  }

  get version() {
    return this.session.project.next(this.session.live.version)
  }

  view() {
    if (this.pending || this.back) return ''
    const { title, owner, project, release } = this.session
    const version = owner ? project.pkg.version : release?.version || ''
    const top = header(this.width, `${title} ${clean(version)}`)
    if (!this.invite) return page(top, this.body(), this.actions(), this.footer())
    const start = command(this.invite).slice(0, this.width - 6)
    const hint = this.copied ? ice.render('✔ Copied') : dim.render('c copy')
    return page(top, `  ${start}…`, `  ${hint}${dim.render(' · esc back')}`)
  }

  body() {
    if (this.chosen) return this.people()
    const { step } = this.session
    const releasing = WORKING.includes(this.busy) || ['request', 'sign', 'publish'].includes(step)
    return releasing ? this.steps() : `${this.details()}\n\n${this.members()}`
  }

  details() {
    const { project, status } = this.session
    const rows = [`  ${dim.render('Status')}  ${clean(status.text)}`]
    if (project) rows.push(`  ${dim.render('Folder')}  ${place(project.dir, this.width - 12)}`)
    return rows.join('\n')
  }

  members() {
    const { room, quorum } = this.session
    const now = room.config?.publicKeys || []
    const width = this.column(this.everyone)
    const rows = this.everyone.map((person) => {
      const mark = now.includes(person.key) ? ice.render('✔') : dim.render('·')
      return `  ${mark} ${this.label(person, width)}`
    })
    const needed = quorum ? ` · ${quorum} must sign` : ''
    return [`  ${dim.render(`Members${needed}`)}`, ...rows, ...this.later(width)].join('\n')
  }

  people() {
    const width = this.column(this.choices)
    return this.choices
      .map((person, i) => {
        const box = this.chosen.has(person.key) ? ice.render('[✔]') : dim.render('[ ]')
        return `  ${i === this.at ? ice.render('›') : ' '} ${box} ${this.label(person, width)}`
      })
      .join('\n')
  }

  steps() {
    const { step, peers, signatures, quorum, owner } = this.session
    const order = ['build', 'request', 'sign', 'publish']
    const at = order.indexOf(step)
    const labels = {
      build: owner && step === 'build' ? 'Build' : 'Built',
      request: step === 'request' ? `Copied ${Math.min(peers, 2)}/2` : 'Copied',
      sign: at >= 2 ? `Signatures ${signatures.length}/${quorum}` : 'Signatures',
      publish: 'Published'
    }
    return order
      .flatMap((name, i) => {
        if (i > at) return `  ${dim.render(`○ ${labels[name]}`)}`
        const mark = ice.render(this.busy ? this.spinner.view() : '●')
        const row =
          i < at ? `  ${ice.render('✔')} ${labels[name]}` : `  ${mark} ${bold.render(labels[name])}`
        return name === 'sign' ? [row, ...this.signers()] : row
      })
      .join('\n')
  }

  signers() {
    const { room, release, signatures } = this.session
    const signed = new Set(
      room.signatures(release).flatMap(({ id, signature }) => {
        return signatures.includes(signature) ? id.split('/').pop() : []
      })
    )
    const { publicKeys } = room.config
    const width = this.column(this.everyone)
    const rows = publicKeys.map((key) => {
      const person = this.find(key)
      const mark = signed.has(person.id) ? ice.render('✔') : dim.render('○')
      return `      ${mark} ${this.label(person, width)}`
    })
    return [...rows, ...this.later(width)]
  }

  later(width) {
    const { next } = this.session.room.config || {}
    if (!next) return []
    return [
      `  ${dim.render('Next time')} ${Number(next.quorum)}/${next.publicKeys.length}`,
      ...next.publicKeys.map(
        (key) => `      ${dim.render('·')} ${this.label(this.find(key), width)}`
      )
    ]
  }

  find(key) {
    return this.session.room.keys.find((person) => person.key === key) || { key, name: 'Not here' }
  }

  get everyone() {
    const { keys, config } = this.session.room
    const listed = [...(config?.publicKeys || []), ...(config?.next?.publicKeys || [])]
    return [...new Set([...listed, ...keys.map(({ key }) => key)])].map((key) => this.find(key))
  }

  column(people) {
    return Math.max(...people.map(({ name }) => this.short(name).length))
  }

  short(name) {
    return clean(name).slice(0, Math.max(6, Math.floor(this.width / 2) - 12))
  }

  label({ name, key }, width = 0) {
    return `${this.short(name).padEnd(width)}  ${dim.render(clean(key).slice(0, 12))}`
  }

  actions() {
    if (this.asking) {
      const { text, note } = this.asking
      const lines = [`  ${text}`, field(this.width, this.input)]
      return [...lines, ...(note ? [`  ${dim.render(note)}`] : [])].join('\n')
    }
    if (this.choosing) return `  How many must sign?\n${field(this.width, this.input)}`
    if (this.chosen) return '  Who signs? Check each code with its person'
    const { selected } = this
    return this.menu
      .map(({ name, text }) => {
        return name === selected.name ? `  ${ice.render('›')} ${bold.render(text)}` : `    ${text}`
      })
      .join('\n')
  }

  footer() {
    const { room, owner } = this.session
    const lines = []
    if (this.busy) lines.push(`  ${ice.render(this.spinner.view())} ${dim.render(`${this.busy}…`)}`)
    if (this.error) lines.push(`  ${red.render(this.error)}`)
    if (this.notice) lines.push(`  ${dim.render(this.notice)}`)
    if (room.owner && !owner) {
      lines.push(`  ${dim.render('To release, open cero in the folder of this project')}`)
    }
    return [...lines, keys(this.hint)].join('\n')
  }

  get hint() {
    if (LOCKED.includes(this.busy)) return 'do not close'
    if (this.asking || this.choosing) return 'enter ok · esc back'
    if (this.chosen) return 'enter next · space check · esc back'
    const end = this.busy ? 'ctrl-c quit' : 'esc back'
    return this.menu.length ? `enter select · ${end}` : `keep open · ${end}`
  }
}

function command(invite) {
  return `npx @cero-base/cli join ${invite}`
}

function noop() {}
