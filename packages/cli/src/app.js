import tui from 'bare-tui'

import { copy } from './clipboard.js'
import { explain } from './errors.js'
import {
  around,
  bold,
  clean,
  command,
  dim,
  field,
  fit,
  header,
  ice,
  keys,
  leave,
  page,
  place,
  red,
  typed
} from './screen.js'
import { COPIES } from './session.js'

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
    this.printed = false
    this.choices = null
    this.chosen = null
    this.removing = null
    this.confirming = null
    this.at = 0
    this.current = null
    this.choosing = false
    this.onward = false
    this.pending = null
    this.running = null
    this.auto = new Set()
    this.seen = ''
    this.busy = ''
    this.error = ''
  }

  init() {
    this.back = false
    const loaded = async () => {
      await this.session.loading
      return { type: 'synced' }
    }
    return batch(this.spinner.init(), this.busy ? null : this.next(), loaded)
  }

  update(msg) {
    if (msg.type === 'spinner.tick') return [this, this.spinner.update(msg)[1]]
    if (msg.type === 'resize') this.width = fit(msg.width)
    if (msg.type === 'notice') this.notice = msg.text
    if (msg.type === 'changed') return [this, this.sync()]
    if (msg.type === 'synced') return [this, this.synced()]
    if (msg.type === 'checked') return [this, this.sign(msg.release)]
    if (msg.type === 'invite') {
      this.invite = msg.text
      this.printed = false
    }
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
    if (!this.offers(this.confirming)) this.confirming = null
    if (this.session.unchecked) return tick(this.retry, () => ({ type: 'changed' }))
    return this.busy ? null : this.next()
  }

  next() {
    if (this.asking) return null
    const { owner, step } = this.session
    if (owner && step === 'request') {
      return this.run('Waiting for 2 other computers', () => this.session.request())
    }
    return this.auto.delete(step) && this.offers(step) ? this.start(step) : null
  }

  offers(step) {
    return this.menu.some(({ name }) => name === step)
  }

  finish(error) {
    const waiting = this.session.owner && this.session.step === 'request'
    if (error && waiting) return tick(this.retry, () => this.attempt(() => this.session.request()))
    this.busy = ''
    this.error = error ? explain(error) : ''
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
    else if (this.removing) this.leaver(msg)
    else if (!this.confirming) this.move(msg)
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
    if (this.removing) return this.keep()
    if (this.confirming) {
      this.confirming = null
      return null
    }
    if (this.busy) return null
    this.current = null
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
    if (names.length) this.current = names[shift(msg, at, names.length)]
  }

  enter() {
    if (this.removing) return this.remove()
    if (this.chosen) return this.choose()
    if (this.confirming) return this.confirm()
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
    const remove = room.others.length ? [{ name: 'remove', text: 'Remove someone' }] : []
    if (step === 'request' && owner && room.copies < COPIES) return [invite]
    const items = []
    if (this.busy || room.removed) return items
    if (step === 'key') items.push({ name: 'key', text: 'Create your signing key' })
    if (step === 'sign' && signer && !signed) {
      items.push({ name: 'sign', text: `Sign ${clean(release.version)}` })
    }
    if (joinable && !this.releasing) items.push({ name: 'key', text: 'Become a signer' })
    if (step === 'publish' && signer) {
      items.push({ name: 'publish', text: `Publish ${clean(release.version)}` })
    }
    if (!owner) return items
    if (step === 'key') return [...items, invite]
    if (this.releasing) return items
    const version = step === 'live' ? this.version : project.pkg.version
    return [
      { name: 'release', text: `Release ${clean(version)}` },
      ...(step === 'setup' ? [] : [{ name: 'signers', text: 'Change who signs' }]),
      ...items,
      invite,
      ...remove
    ]
  }

  start(name) {
    if (name === 'key') return this.makeKey()
    if (name === 'signers') return this.pick()
    if (name === 'invite') return this.share()
    if (name === 'remove') return this.leaveOut()
    if (name === 'release') return this.release()
    this.confirming = name
    return null
  }

  confirm() {
    const name = this.confirming
    this.confirming = null
    if (!this.offers(name)) return null
    if (name === 'sign') return this.look()
    const version = clean(this.session.release.version)
    return this.run('Publishing', async () => {
      await this.session.publish()
      this.notice = `${version} is live`
    })
  }

  release() {
    const { session } = this
    if (session.step === 'setup') {
      this.onward = true
      return this.pick()
    }
    if (session.step === 'live') session.project.raise(this.version)
    this.auto = new Set(['sign'])
    return this.run('Building', () => this.build())
  }

  async build() {
    const { project } = this.session
    this.busy = 'Building'
    await project.build()
    this.busy = 'Uploading'
    await this.session.upload()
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

  leaver(msg) {
    if (!this.removing.sure) this.at = shift(msg, this.at, this.removing.people.length)
  }

  leaveOut() {
    this.removing = { people: this.session.room.others, sure: false }
    this.at = 0
    return null
  }

  keep() {
    this.error = ''
    if (this.removing.sure) this.removing.sure = false
    else this.removing = null
    return null
  }

  remove() {
    const { people, sure } = this.removing
    const { id, key, name } = people[this.at]
    this.error = ''
    if (this.signs(key)) {
      this.error = `${this.short(name)} signs. Change who signs and release first`
    } else if (sure) {
      this.removing = null
      return this.run('Removing', async () => {
        await this.session.room.remove(id)
        this.notice = `${this.short(name)} was removed`
      })
    } else {
      this.removing.sure = true
    }
    return null
  }

  signs(key) {
    const { keys, config } = this.session.room
    if (keys.filter((person) => person.key === key).length > 1) return false
    return [...(config?.publicKeys || []), ...(config?.next?.publicKeys || [])].includes(key)
  }

  pick() {
    this.choices = this.session.room.keys
    this.chosen = new Set(this.choices.map(({ key }) => key))
    this.at = 0
    return null
  }

  stop() {
    this.choices = this.chosen = null
    this.choosing = this.onward = false
    return null
  }

  mark(msg) {
    this.at = shift(msg, this.at, this.choices.length)
    if (!msg.is('space')) return
    this.error = ''
    const { key } = this.choices[this.at]
    if (!this.chosen.delete(key)) this.chosen.add(key)
  }

  get picked() {
    return [...new Set(this.choices.map(({ key }) => key))].filter((key) => this.chosen.has(key))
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
    const { onward, session } = this
    this.stop()
    if (onward) this.auto = new Set(['sign'])
    return this.run('Setting up', async () => {
      await session.setup(keys, quorum)
      this.seen = session.shown
      if (onward) await this.build()
    })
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
    return this.outside('Printing the invite', async () => {
      leave()
      this.printed = true
      console.log(`\n${text}\n`)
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
    if (this.pending || this.back) return ''
    const { title } = this.session
    const top = header(this.width, this.releasing ? `${title} ${this.target}` : title)
    if (!this.invite) return page(top, this.body(), this.actions(), this.footer())
    const start = command(this.invite).slice(0, this.width - 6)
    const copying = this.printed ? 'Quit to see it whole' : 'c copy'
    const hint = this.copied ? ice.render('✔ Copied') : dim.render(copying)
    return page(top, `  ${start}…`, `  ${hint}${dim.render(' · esc back')}`)
  }

  body() {
    if (this.chosen) return this.people()
    if (this.removing) return this.leavers()
    return this.releasing ? this.steps() : `${this.details()}\n\n${this.members()}`
  }

  get target() {
    const { owner, project, release } = this.session
    return clean(owner ? project.pkg.version : release?.version || '')
  }

  get releasing() {
    const { step } = this.session
    return WORKING.includes(this.busy) || ['request', 'sign', 'publish'].includes(step)
  }

  details() {
    const { project, status, live } = this.session
    const row = (name, text) => `  ${dim.render(name.padEnd(12))}  ${text}`
    const rows = [row('Last release', live ? clean(live.version) : 'none yet')]
    if (status.text) rows.unshift(row('Status', clean(status.text)))
    if (project) rows.push(row('Folder', place(project.dir, this.width - 18)))
    return rows.join('\n')
  }

  members() {
    const now = this.session.room.config?.publicKeys || []
    const { everyone } = this
    const width = this.column(everyone)
    const rows = everyone.map((person) => {
      const note = now.includes(person.key) ? this.note('signer') : ''
      return `  ${dim.render('·')} ${this.called(person, width)}${note}`
    })
    return [`  ${dim.render('Members')}`, ...few(rows), ...this.later(width)].join('\n')
  }

  leavers() {
    const { people } = this.removing
    const width = this.column(people)
    const rows = people.map((person, i) => {
      const label = this.label(person, width)
      return i === this.at ? `  ${ice.render('›')} ${label}` : `    ${label}`
    })
    return around(rows, this.at).join('\n')
  }

  people() {
    const width = this.column(this.choices)
    const rows = this.choices.map((person, i) => {
      const box = this.chosen.has(person.key) ? ice.render('[✔]') : dim.render('[ ]')
      return `  ${i === this.at ? ice.render('›') : ' '} ${box} ${this.label(person, width)}`
    })
    return around(rows, this.at).join('\n')
  }

  steps() {
    const { session } = this
    const { step, peers, count, signer, signed } = session
    const order = ['build', 'request', 'sign', 'publish']
    const at = order.indexOf(step)
    const version = this.target
    const missing = step === 'sign' ? `Waiting for ${clean(session.waiting)}` : ''
    const waiting = session.checking ? 'Checking signatures' : missing
    const labels = {
      build: ['Build', 'Building', 'Built'],
      request: ['Copy', `Copying ${Math.min(peers, 2)}/2`, 'Copied'],
      sign: [`Sign ${version}`, signer && !signed ? `Sign ${version}` : waiting, `Signed ${count}`],
      publish: [`Publish ${version}`, signer ? `Publish ${version}` : 'Waiting to be published']
    }
    return order
      .flatMap((name, i) => {
        const [later, now, done] = labels[name]
        if (i > at) return `  ${dim.render(`○ ${later}`)}`
        const next = this.offers(name) ? '›' : '●'
        const mark = ice.render(this.busy ? this.spinner.view() : next)
        const row =
          i < at
            ? `  ${ice.render('✔')} ${done}`
            : `  ${mark} ${bold.render(name === 'request' ? now : this.busy || now)}`
        return name === 'sign' && i <= at ? [row, ...this.signers()] : row
      })
      .join('\n')
  }

  signers() {
    const { room, release, signatures, step, checking } = this.session
    const sent = room.signatures(release).map(({ id }) => id.split('/').pop())
    const signed = new Set(
      room.signatures(release).flatMap(({ id, signature }) => {
        return signatures.includes(signature) ? id.split('/').pop() : []
      })
    )
    const { publicKeys } = room.config
    const width = this.column(this.listed)
    const rows = publicKeys.flatMap((key) => {
      const done = room.keys.some((row) => row.key === key && signed.has(row.id))
      if (!done && step === 'publish') return []
      const mark = done ? ice.render('✔') : dim.render('○')
      const here = checking && room.keys.some((row) => row.key === key && sent.includes(row.id))
      const note = done ? this.note('signed', ice) : this.note(here ? 'checking' : 'waiting')
      return `      ${mark} ${this.called(this.find(key), width)}${note}`
    })
    return [...few(rows, 10), ...this.later(width)]
  }

  later(width) {
    const { next } = this.session.room.config || {}
    if (!next) return []
    return [
      `  ${dim.render(`From the next release, ${Number(next.quorum)} of these sign`)}`,
      ...next.publicKeys.map(
        (key) => `      ${dim.render('·')} ${this.label(this.find(key), width)}`
      )
    ]
  }

  find(key) {
    return { key, name: this.session.room.holders(key) }
  }

  get listed() {
    const { publicKeys, next } = this.session.room.config
    return [...publicKeys, ...(next?.publicKeys || [])].map((key) => this.find(key))
  }

  column(people) {
    return Math.max(...people.map(({ name }) => this.short(name).length))
  }

  short(name) {
    return clean(name).slice(0, Math.max(6, Math.floor(this.width / 2) - 12))
  }

  note(text, color = dim) {
    return this.width < 45 ? '' : `  ${color.render(text)}`
  }

  get everyone() {
    const { room } = this.session
    const keys = room.config?.publicKeys || []
    const away = keys.filter((key) => !room.people.some((person) => person.key === key))
    return [...away.map((key) => this.find(key)), ...room.people]
  }

  called(person, width) {
    const name = this.short(person.name)
    const same = this.everyone.filter((other) => this.short(other.name) === name)
    return same.length > 1 ? this.label(person, width) : name.padEnd(width)
  }

  label({ name, key }, width = 0) {
    return `${this.short(name).padEnd(width)}  ${dim.render(clean(key).slice(0, 12) || 'no key')}`
  }

  actions() {
    if (this.asking) {
      const { text, note } = this.asking
      const lines = [`  ${text}`, field(this.width, this.input)]
      return [...lines, ...(note ? [`  ${dim.render(note)}`] : [])].join('\n')
    }
    if (this.choosing) {
      return `  How many of ${this.picked.length} must sign?\n${field(this.width, this.input)}`
    }
    if (this.removing) return this.question()
    if (this.confirming) return `  ${areYouSure(this.confirming, this.session.release.version)}`
    if (this.chosen) return '  Who signs? Check each code with its person'
    const { selected } = this
    if (this.releasing && this.offers(this.session.step)) return ''
    return this.menu
      .map(({ name, text }) => {
        return name === selected.name ? `  ${ice.render('›')} ${bold.render(text)}` : `    ${text}`
      })
      .join('\n')
  }

  question() {
    const { people, sure } = this.removing
    if (!sure) return '  Remove who?'
    return `  ${red.render(areYouSure('remove', this.short(people[this.at].name)))}`
  }

  footer() {
    const { room, owner, behind } = this.session
    const lines = []
    if (this.busy && !this.releasing) {
      lines.push(`  ${ice.render(this.spinner.view())} ${dim.render(`${this.busy}…`)}`)
    }
    if (this.error) lines.push(`  ${red.render(this.error)}`)
    if (this.notice) lines.push(`  ${dim.render(this.notice)}`)
    if (room.owner && !owner) {
      const how = behind
        ? 'This folder is old. Run git pull to release from here'
        : 'To release, open cero in the folder of this project'
      lines.push(`  ${dim.render(how)}`)
    }
    return [...lines, keys(this.hint)].join('\n')
  }

  get hint() {
    if (LOCKED.includes(this.busy)) return 'do not close'
    if (this.asking || this.choosing) return 'enter ok · esc back'
    if (this.removing?.sure || this.confirming) return 'enter yes · esc no'
    if (this.removing) return 'enter select · ↑↓ move · esc back'
    if (this.chosen) return 'enter next · ↑↓ move · space check · esc back'
    const end = this.busy ? 'ctrl-c quit' : 'esc back'
    if (!this.menu.length) return end
    return `enter select${this.menu.length > 1 ? ' · ↑↓ move' : ''} · ${end}`
  }
}

function areYouSure(action, what) {
  return `Are you sure you want to ${action} ${clean(what)}?`
}

function few(rows, most = 5) {
  if (rows.length <= most) return rows
  return [...rows.slice(0, most), `    ${dim.render(`${rows.length - most} more`)}`]
}

function shift(msg, at, total) {
  const by = msg.is('down') ? 1 : msg.is('up') ? -1 : 0
  return Math.max(0, Math.min(total - 1, at + by))
}

function noop() {}
