import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import process from 'bare-process'
import tty from 'bare-tty'
import tui from 'bare-tui'

import { LOGO } from './logo.js'

const { style, spinner, textinput, quit } = tui
const WIDTH = 60
const ENTER = '\x1b[?1049h'
const LEAVE = '\x1b[?1049l'
const ESCAPE = 15
const HEIGHT = 24
const ROOMY = 46

export const QUIT = new Error('Closed')

const ICE = 81
const STEEL = 31
const SLATE = 67

export const bold = style().bold(true)
export const dim = style().foreground(SLATE)
export const ice = style().foreground(ICE)
export const red = style().foreground(203)
const name = style().bold(true).foreground(ICE)
const box = style().border(style.borders.rounded).borderForeground(STEEL).padding(0, 1)
const lit = style().border(style.borders.rounded).borderForeground(ICE).padding(0, 1)

export function header(width, title = '') {
  return box
    .width(width)
    .render(`${ice.render('◆')} ${name.render('cero')}  ${title && bold.render(title)}`)
}

export function field(width, input) {
  const room = width - 8
  const { value } = input
  const long = value.length > room
  const shown = long ? typed({ secret: isSecret(input), value: value.slice(-room) }) : input
  return lit.width(width).render(shown.view())
}

export function typed({ value = '', placeholder = '', secret = false } = {}) {
  const echoMode = secret ? 'password' : 'normal'
  return textinput.create({ prompt: '› ', value, placeholder, echoMode }).focus()
}

export function clean(text) {
  return String(text).replace(/\p{C}/gu, '')
}

export function keys(text) {
  const [first, ...rest] = text.split(' · ')
  if (!first.startsWith('enter')) return `  ${dim.render(text)}`
  return `  ${ice.render(first)}${dim.render(rest.map((key) => ` · ${key}`).join(''))}`
}

export function command(code) {
  return `npx @cero-base/cli join ${code}`
}

export function fit(width) {
  return Math.max(30, Math.min(WIDTH, width - 4))
}

function resize(model, { width, height }) {
  model.width = fit(width)
  model.height = height
}

export function page(...parts) {
  return '\n' + parts.filter(Boolean).join('\n\n') + '\n'
}

export function welcome({ width, height }, version, ...parts) {
  const full = page(`${LOGO}     ${dim.render(version)}`, ...parts)
  if (width >= ROOMY && full.split('\n').length <= height) return full
  return page(header(width, version), ...parts)
}

export class Ask {
  constructor({ logo, title, text, note, error, value, items, write, secret, hint, at = 0 }) {
    this.logo = logo
    this.title = title
    this.text = text
    this.note = note
    this.error = error
    this.items = items
    this.hint = hint
    this.secret = secret
    this.input = write || secret || value ? typed({ placeholder: value, secret }) : null
    this.value = value
    this.at = at
    this.width = WIDTH
    this.height = HEIGHT
    this.closed = false
    this.quit = false
    this.answer = null
  }

  update(msg) {
    if (msg.type === 'resize') resize(this, msg)
    if (msg.type === 'notice') this.note = msg.text
    if (msg.type !== 'key') return [this, null]
    if (msg.is('ctrl+c')) this.quit = true
    if (msg.is('ctrl+c', 'esc', 'alt+escape')) return [this, this.close(null)]
    if (msg.is('enter')) return [this, this.picked === '' ? null : this.close(this.picked)]
    if (this.input) this.input.update(msg)
    else if (this.items && msg.is('up')) this.at = Math.max(0, this.at - 1)
    else if (this.items && msg.is('down')) this.at = Math.min(this.rows.length - 1, this.at + 1)
    return [this, null]
  }

  get rows() {
    return typeof this.items === 'function' ? this.items() : this.items
  }

  get picked() {
    if (this.secret) return this.input.value
    if (this.input) return this.input.value.trim() || this.value || ''
    return this.items ? this.at : true
  }

  close(answer) {
    this.answer = answer
    this.closed = true
    return quit
  }

  view() {
    if (this.closed) return ''
    const lines = []
    if (this.text) lines.push(`  ${clean(this.text)}`)
    if (this.input) lines.push(field(this.width, this.input))
    if (this.items) lines.push(...this.list())
    const notes = []
    if (this.error) notes.push(`  ${red.render(this.error)}`)
    if (this.note) notes.push(`  ${dim.render(this.note)}`)
    const parts = [lines.join('\n'), notes.join('\n'), keys(this.hint)]
    if (this.logo) return welcome(this, this.logo, ...parts)
    return page(header(this.width, clean(this.title || '')), ...parts)
  }

  list() {
    const half = Math.floor(this.width / 2)
    const rows = this.rows.map((row) => ({ ...row, text: clean(row.text).slice(0, half) }))
    const width = Math.max(...rows.map(({ text }) => text.length))
    const lines = rows.map(({ text, detail = '', mine, heading }, i) => {
      const label = text.padEnd(width)
      const about = clean(detail).slice(0, this.width - width - 7)
      const start = i === this.at ? `${ice.render('›')} ${bold.render(label)}` : `  ${label}`
      const row = `  ${start}   ${(mine ? ice : dim).render(about)}`.trimEnd()
      if (!heading) return row
      const title = `  ${dim.render(heading)}`
      return i ? ['', title, row] : [title, row]
    })
    return around(lines, this.at).flat()
  }
}

class Wait {
  constructor(text, logo) {
    this.text = text
    this.logo = logo
    this.spinner = spinner.create({ frames: spinner.dots })
    this.width = WIDTH
    this.height = HEIGHT
    this.closed = false
    this.stopped = false
  }

  init() {
    return this.spinner.init()
  }

  update(msg) {
    if (msg.type === 'resize') resize(this, msg)
    if (msg.type === 'spinner.tick') return [this, this.spinner.update(msg)[1]]
    if (msg.type === 'text') this.text = msg.text
    if (msg.type === 'closed') this.closed = true
    if (msg.type === 'key' && msg.is('ctrl+c', 'esc', 'alt+escape')) this.stopped = true
    return [this, this.closed || this.stopped ? quit : null]
  }

  view() {
    if (this.closed || this.stopped) return ''
    const doing = `  ${ice.render(this.spinner.view())} ${dim.render(`${this.text}…`)}`
    return this.logo ? welcome(this, this.logo, doing) : page(header(this.width), doing)
  }
}

export class Stage {
  constructor() {
    this.program = null
    this.closed = false
  }

  async show(model, first = null) {
    if (this.closed) throw QUIT
    await show(model, (program) => {
      this.program = program
      program.send(first)
    })
    this.program = null
    if (this.closed || model.quit) throw QUIT
  }

  async ask(question) {
    const model = new Ask(question)
    await this.show(model)
    return model.answer
  }

  send(msg) {
    this.program?.send(msg)
  }

  close() {
    if (!this.program) process.exit(0)
    this.closed = true
    this.program.quit()
  }
}

export async function wait(work, text = 'Opening', logo = '') {
  const say = (text) => program?.send({ type: 'text', text })
  let program = null
  if (typeof work === 'function') work = work(say)
  if (!tty.isTTY(0) || !tty.isTTY(1)) return work
  const model = new Wait(text, logo)
  const shown = show(model, (opened) => (program = opened))
  shown.then(() => model.stopped && process.exit(0))
  try {
    return await work
  } finally {
    program.send({ type: 'closed' })
    await shown
  }
}

let full = false

function enter() {
  if (full || !tty.isTTY(1)) return
  full = true
  fs.writeSync(1, ENTER)
}

export function leave() {
  if (!full) return
  full = false
  try {
    fs.writeSync(1, LEAVE)
  } catch {
    // the terminal was closed
  }
}

process.on('exit', leave)

export function run(program) {
  const running = program.run()
  if (program._decoder) program._decoder._escapeDelay = ESCAPE
  return running
}

async function show(model, onopen = noop) {
  enter()
  const program = new tui.Program(model, { altScreen: false, fps: 0, ...terminal() })
  onopen(program)
  try {
    await run(program)
  } finally {
    program.input?.destroy()
    program.output?.destroy()
  }
}

export function around(rows, at, most = 10) {
  const start = Math.max(0, Math.min(rows.length - most, at - Math.floor(most / 2)))
  const below = rows.length - start - most
  const shown = rows.slice(start, start + most)
  if (start > 0) shown.unshift(`    ${dim.render(`↑ ${start} more`)}`)
  if (below > 0) shown.push(`    ${dim.render(`↓ ${below} more`)}`)
  return shown
}

export function place(dir, width) {
  const home = os.homedir()
  const text = clean(dir.startsWith(home + path.sep) ? `~${dir.slice(home.length)}` : dir)
  return text.length > width ? `…${text.slice(1 - width)}` : text
}

function isSecret({ echoMode }) {
  return echoMode === 'password'
}

function terminal() {
  if (os.platform() === 'win32') return {}
  const open = () => fs.openSync('/dev/tty', 'r+')
  return { input: new tty.ReadStream(open()), output: new tty.WriteStream(open()) }
}

function noop() {}
