import tui from 'bare-tui'

import { copy } from './clipboard.js'
import { bold, clean, dim, field, fit, header, ice, keys, page, red, typed } from './screen.js'

const { spinner, batch, quit, tick } = tui
const RETRY = 5000
const LOCKED = ['Publishing']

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
    return this.auto.delete(step) ? this.act() : null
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
    if (msg.is('i') && !this.chosen && this.session.owner) return this.share()
    if (this.busy) return null
    if (msg.is('enter')) return this.enter()
    if (this.choosing) this.input.update(msg)
    else if (this.chosen) this.mark(msg)
    else if (msg.is('s') && this.changeable) this.pick()
    else if (msg.is('k') && this.session.joinable) return this.makeKey()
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

  enter() {
    this.error = ''
    this.notice = ''
    this.seen = this.session.shown
    return this.chosen ? this.choose() : this.act()
  }

  act() {
    const { session } = this
    if (session.step === 'key') return this.makeKey()
    if (session.step === 'setup' && session.owner) return this.pick()
    if (session.step === 'live' && session.owner) session.project.raise(this.version)
    if (session.step === 'build' && session.owner) {
      this.auto = new Set(['sign', 'publish'])
      return this.run('Building', async () => {
        await session.project.build()
        this.busy = 'Uploading'
        await session.upload()
      })
    }
    if (session.step === 'sign' && session.signer && !session.signed) {
      this.busy = 'Checking the release'
      const { release } = session
      return async () => {
        const result = await this.attempt(() => session.check(release, this.seen))
        return result.error ? result : { type: 'checked', release }
      }
    }
    if (session.step === 'publish' && session.owner) {
      return this.run('Publishing', () => session.publish())
    }
    return null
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

  get changeable() {
    return !this.busy && this.session.owner && ['build', 'live'].includes(this.session.step)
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
    if (!this.invite) return page(top, this.body(), this.footer())
    const start = command(this.invite).slice(0, this.width - 6)
    const hint = this.copied ? ice.render('✔ Copied') : dim.render('c copy')
    return page(top, `  ${start}…`, `  ${hint}${dim.render(' · esc back')}`)
  }

  body() {
    const { step } = this.session
    return this.chosen || step === 'key' || step === 'setup' ? this.people() : this.steps()
  }

  people() {
    const people = this.choices || this.session.room.keys
    const width = this.column(people)
    return people
      .map((person, i) => {
        const label = this.label(person, width)
        if (!this.chosen) return `  ${ice.render('✔')} ${label}`
        const box = this.chosen.has(person.key) ? ice.render('[✔]') : dim.render('[ ]')
        return `  ${i === this.at ? ice.render('›') : ' '} ${box} ${label}`
      })
      .join('\n')
  }

  steps() {
    const { step, peers, signatures, quorum, owner, live } = this.session
    if (step === 'live') {
      return live ? `  ${ice.render('✔')} ${clean(live.version)} is live` : '  No release yet'
    }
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
    const people = new Map(room.keys.map((person) => [person.key, person]))
    const find = (key) => people.get(key) || { key, name: 'Not here' }
    const { publicKeys, next } = room.config
    const width = this.column([...publicKeys, ...(next?.publicKeys || [])].map(find))
    const now = publicKeys.map((key) => {
      const person = find(key)
      const mark = signed.has(person.id) ? ice.render('✔') : dim.render('○')
      return `      ${mark} ${this.label(person, width)}`
    })
    if (!next) return now
    return [
      ...now,
      `  ${dim.render('Next time')} ${Number(next.quorum)}/${next.publicKeys.length}`,
      ...next.publicKeys.map((key) => `      ${dim.render('·')} ${this.label(find(key), width)}`)
    ]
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

  footer() {
    const lines = []
    if (this.busy) lines.push(`  ${ice.render(this.spinner.view())} ${dim.render(`${this.busy}…`)}`)
    if (this.error) lines.push(`  ${red.render(this.error)}`)
    if (this.notice) lines.push(`  ${dim.render(this.notice)}`)
    lines.push(...(LOCKED.includes(this.busy) ? [keys('do not close')] : this.ask()))
    return lines.join('\n')
  }

  ask() {
    const { step, owner, signer, signed, joinable, project, room } = this.session
    const invite = owner ? ' · i invite' : ''
    const change = this.changeable ? ' · s signers' : ''
    const become = joinable ? ' · k sign too' : ''
    const actions = `${change}${become}${invite}`
    const end = `${actions} · esc back`
    if (this.busy) return [keys(`${actions} · ctrl-c quit`.slice(3))]
    if (this.asking) {
      const { text, note } = this.asking
      const lines = [`  ${text}`, field(this.width, this.input), keys('enter ok · esc back')]
      return note ? lines.toSpliced(2, 0, `  ${dim.render(note)}`) : lines
    }
    if (this.choosing) {
      return ['  How many must sign?', field(this.width, this.input), keys('enter ok · esc back')]
    }
    if (this.chosen) {
      return [
        '  Who signs? Check each code with its person',
        keys('enter next · space check · esc back')
      ]
    }
    if (step === 'key') return ['  No signing key yet', keys(`enter create key${end}`)]
    if (step === 'setup' && owner) return [keys(`enter next${end}`)]
    if (step === 'build') return [keys(`enter release ${clean(project.pkg.version)}${end}`)]
    if (step === 'sign' && signer && !signed) return [keys(`enter sign${end}`)]
    if (step === 'publish' && owner) return [keys(`enter publish${end}`)]
    if (step === 'live' && owner) return [keys(`enter release ${this.version}${end}`)]
    const away = room.owner && !owner
    const elsewhere = `  ${dim.render('To release, open cero in the folder of this app')}`
    return [...(away ? [elsewhere] : []), keys(`keep open${end}`)]
  }
}

function command(invite) {
  return `npx @cero-base/cli join ${invite}`
}

function noop() {}
