import tui from 'bare-tui'

import { copy } from './clipboard.js'

const { style, spinner, textinput, batch, quit, tick } = tui
const WIDTH = 60
const RETRY = 5000
const LOCKED = ['Publishing']

const bold = style().bold(true)
const dim = style().foreground(244)
const green = style().foreground('green')
const red = style().foreground('red')
const box = style().border(style.borders.rounded).borderForeground(240).padding(0, 1)

export class App {
  constructor({ session, keypair, signature, prompt, retry = RETRY, notice = '' }) {
    this.session = session
    this.prompt = prompt
    this.keypair = keypair
    this.signature = signature
    this.retry = retry
    this.notice = notice
    this.width = WIDTH
    this.spinner = spinner.create({ frames: spinner.dots })
    this.input = textinput.create({ prompt: '› ' }).focus()
    this.choices = null
    this.left = null
    this.choosing = false
    this.pending = null
    this.running = null
    this.busy = ''
    this.error = ''
  }

  init() {
    return batch(this.spinner.init(), this.busy ? null : this.next())
  }

  update(msg) {
    if (msg.type === 'spinner.tick') return [this, this.spinner.update(msg)[1]]
    if (msg.type === 'resize') this.width = Math.max(30, Math.min(WIDTH, msg.width - 4))
    if (msg.type === 'notice') this.notice = msg.text
    if (msg.type === 'changed') return [this, this.sync()]
    if (msg.type === 'synced') return [this, this.synced()]
    if (msg.type === 'checked') return [this, this.sign(msg.release)]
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
    const { owner, step } = this.session
    if (owner && step === 'request') {
      return this.run('Waiting for 2 other computers to copy it', () => this.session.request())
    }
    return null
  }

  finish(error) {
    const waiting = this.session.owner && this.session.step === 'request'
    if (error && waiting) return tick(this.retry, () => this.attempt(() => this.session.request()))
    this.busy = ''
    this.error = error ? error.message : ''
    return error ? null : this.next()
  }

  press(msg) {
    if (this.left && msg.is('esc', 'alt+escape')) return this.stop()
    if (msg.is('ctrl+c', 'esc', 'alt+escape', 'q')) return LOCKED.includes(this.busy) ? null : quit
    if (msg.is('i') && !this.left && this.session.owner) return this.share()
    if (this.busy) return null
    if (msg.is('enter')) return this.enter()
    if (this.choosing) this.input.update(msg)
    else if (this.left) this.toggle(msg)
    else if (msg.is('s') && this.changeable) this.pick()
    else if (msg.is('k') && this.session.joinable) return this.makeKey()
    return null
  }

  enter() {
    this.error = ''
    const { session } = this
    if (this.left) return this.choose()
    if (session.step === 'key') return this.makeKey()
    if (session.step === 'setup' && session.owner) return this.pick()
    if (session.step === 'live' && session.owner) session.project.raise(this.version)
    if (session.step === 'build' && session.owner) {
      return this.run('Building', async () => {
        await session.project.build()
        this.busy = 'Uploading'
        await session.upload()
      })
    }
    if (session.step === 'sign' && session.signer && !session.signed) {
      this.busy = 'Checking the release'
      const { release, shown } = session
      return async () => {
        const result = await this.attempt(() => session.check(release, shown))
        return result.error ? result : { type: 'checked', release }
      }
    }
    if (session.step === 'publish' && session.owner) {
      return this.run('Publishing', () => session.publish())
    }
    return null
  }

  sign(release) {
    return this.outside('Signing', async () => {
      await this.session.sign(await this.signature(release.request), release)
    })
  }

  makeKey() {
    return this.outside('Making your key', async () => {
      await this.keypair()
      this.notice = 'Back up ~/.pear/default and ~/.pear/default.public. Nobody can replace them.'
    })
  }

  get changeable() {
    return !this.busy && this.session.owner && ['build', 'live'].includes(this.session.step)
  }

  pick() {
    this.choices = this.session.room.keys
    this.left = new Set()
    return null
  }

  stop() {
    this.choices = this.left = null
    this.choosing = false
    return null
  }

  toggle(msg) {
    this.choices.forEach(({ key }, i) => {
      if (msg.is(String(i + 1)) && !this.left.delete(key)) this.left.add(key)
    })
  }

  get picked() {
    return this.choices.map(({ key }) => key).filter((key) => !this.left.has(key))
  }

  choose() {
    const keys = this.picked
    const total = keys.length
    if (!total) return null
    if (!this.choosing && total > 1) {
      this.choosing = true
      this.input.setValue(String(Math.floor(total / 2) + 1))
      return null
    }
    const quorum = total > 1 ? Number(this.input.value) : 1
    if (!(Number.isInteger(quorum) && quorum > 0 && quorum <= total)) {
      this.error = `Type a number from 1 to ${total}`
      return null
    }
    this.stop()
    return this.run('Setting up', () => this.session.setup(keys, quorum))
  }

  share() {
    return this.outside('Making an invite', async () => {
      const invite = `npx @cero-base/cli join ${await this.session.room.invite()}`
      let text = `\n  Send this to each person:\n\n${invite}\n\n  c copy · enter go back\n`
      while ((await this.prompt(text)) === 'c') {
        text = (await copy(invite)) ? '\n  Copied\n' : '\n  Could not copy. Select it instead.\n'
      }
    })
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
    const parts = [this.header(), this.body(), this.footer()].filter(Boolean)
    return '\n' + parts.join('\n\n') + '\n'
  }

  header() {
    const { room, release, quorum, owner, project, next } = this.session
    const version = owner ? project.pkg.version : release?.version || ''
    const about = quorum
      ? `${count(room.config)} must sign${next ? `, then ${count(room.config.next)}` : ''}`
      : 'Choose who signs your releases'
    return box
      .width(this.width)
      .render(
        `${green.render('◆')} ${bold.render('cero')}  ${this.session.title} ${clean(version)}\n  ${dim.render(about)}`
      )
  }

  body() {
    const { step } = this.session
    return this.left || step === 'key' || step === 'setup' ? this.people() : this.steps()
  }

  people() {
    const keys = this.choices || this.session.room.keys
    return keys
      .map((person, i) => {
        const mark = this.left?.has(person.key) ? dim.render('○') : green.render('✔')
        return `  ${this.left ? `${i + 1} ` : ''}${mark} ${label(person)}`
      })
      .join('\n')
  }

  steps() {
    const { step, peers, signatures, quorum, owner, live } = this.session
    if (step === 'live') {
      return live ? `  ${green.render('✔')} ${clean(live.version)} is live` : '  No release yet'
    }
    const order = ['build', 'request', 'sign', 'publish']
    const at = order.indexOf(step)
    const labels = {
      build: owner ? 'Build and upload' : 'Built and uploaded',
      request:
        step === 'request' ? `Copied to 2 computers  ${peers} connected` : 'Copied to 2 computers',
      sign: at >= 2 ? `Signatures  ${signatures.length} of ${quorum}` : 'Signatures',
      publish: 'Published'
    }
    return order
      .flatMap((name, i) => {
        if (i > at) return `  ${dim.render(`○ ${labels[name]}`)}`
        const mark = this.busy ? this.spinner.view() : '●'
        const row =
          i < at
            ? `  ${green.render('✔')} ${labels[name]}`
            : `  ${mark} ${bold.render(labels[name])}`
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
    const list = (keys, mark) =>
      keys.map((key) => {
        const person = people.get(key) || { key, name: 'Not here' }
        return `      ${mark(person)} ${label(person)}`
      })
    const now = list(room.config.publicKeys, ({ id }) =>
      signed.has(id) ? green.render('✔') : dim.render('○')
    )
    const { next } = room.config
    if (!next) return now
    return [
      ...now,
      `  ${dim.render('After this, updates need')} ${count(next)}`,
      ...list(next.publicKeys, () => dim.render('·'))
    ]
  }

  footer() {
    const lines = []
    if (this.busy) lines.push(`  ${this.spinner.view()} ${dim.render(`${this.busy}…`)}`)
    if (this.error) lines.push(`  ${red.render(this.error)}`)
    if (LOCKED.includes(this.busy)) lines.push(`  ${dim.render('Do not close this')}`)
    else lines.push(...this.ask())
    if (this.notice) lines.push(`  ${dim.render(this.notice)}`)
    return lines.join('\n')
  }

  ask() {
    const { step, owner, signer, signed, room, joinable } = this.session
    const invite = owner ? ' · i invite' : ''
    const change = this.changeable ? ' · s signers' : ''
    const become = joinable ? ' · k become a signer' : ''
    const end = `${change}${become}${invite} · esc quit`
    const total = (this.choices || room.keys).length
    if (this.busy) return [keys(end.slice(3))]
    if (this.choosing) {
      return [
        `  How many of the ${this.picked.length} must sign?`,
        box.width(this.width).render(this.input.view()),
        keys('enter save · esc back')
      ]
    }
    if (this.left) {
      return [
        '  Who signs? Check each code with its person, names can be faked.',
        keys(`enter next${total > 1 ? ` · 1-${total} leave out` : ''} · esc back`)
      ]
    }
    if (step === 'key') {
      return ['  Sign releases with this computer? You choose a password.', keys(`enter yes${end}`)]
    }
    if (step === 'setup') {
      return owner
        ? ['  Invite the others, or start alone.', keys(`enter choose who signs${end}`)]
        : ['  Waiting for the set-up to finish.', keys('esc quit')]
    }
    if (step === 'build') return [keys(`enter build and upload${end}`)]
    if (step === 'sign' && signer && !signed) return [keys(`enter sign${end}`)]
    if (step === 'publish' && owner) return [keys(`enter publish to everyone${end}`)]
    if (step === 'live' && owner) return [keys(`enter release ${this.version}${end}`)]
    return [`  ${dim.render('Leave this open to keep the app online.')}`, keys(end.slice(3))]
  }
}

function label({ name, key }) {
  return `${clean(name)}  ${dim.render(clean(key).slice(0, 12))}`
}

function count({ quorum, publicKeys }) {
  return `${Number(quorum)} of ${publicKeys.length}`
}

function clean(text) {
  return String(text).replace(/\p{Cc}/gu, '')
}

function keys(text) {
  return `  ${dim.render(text)}`
}

function noop() {}
