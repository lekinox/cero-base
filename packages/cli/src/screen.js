import fs from 'bare-fs'
import os from 'bare-os'
import process from 'bare-process'
import tty from 'bare-tty'
import tui from 'bare-tui'

const { style, spinner, textinput, quit } = tui
const WIDTH = 60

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
  return lit.width(width).render(input.view())
}

export function keys(text) {
  const [first, ...rest] = text.split(' · ')
  if (!first.startsWith('enter')) return `  ${dim.render(text)}`
  return `  ${ice.render(first)}${dim.render(rest.map((key) => ` · ${key}`).join(''))}`
}

export function fit(width) {
  return Math.max(30, Math.min(WIDTH, width - 4))
}

export function page(...parts) {
  return '\n' + parts.filter(Boolean).join('\n\n') + '\n'
}

export class Ask {
  constructor({ title, text, note, value, items, hint }) {
    this.title = title
    this.text = text
    this.note = note
    this.items = items
    this.hint = hint
    this.input = value ? textinput.create({ prompt: '› ', placeholder: value }).focus() : null
    this.value = value
    this.at = 0
    this.width = WIDTH
    this.closed = false
    this.answer = null
  }

  update(msg) {
    if (msg.type === 'resize') this.width = fit(msg.width)
    if (msg.type !== 'key') return [this, null]
    if (msg.is('ctrl+c', 'esc', 'alt+escape')) return [this, this.close(null)]
    if (msg.is('enter')) return [this, this.close(this.picked)]
    if (this.input) this.input.update(msg)
    else if (this.items && msg.is('up')) this.at = Math.max(0, this.at - 1)
    else if (this.items && msg.is('down')) this.at = Math.min(this.items.length - 1, this.at + 1)
    return [this, null]
  }

  get picked() {
    if (this.input) return this.input.value.trim() || this.value
    return this.items ? this.at : true
  }

  close(answer) {
    this.answer = answer
    this.closed = true
    return quit
  }

  view() {
    if (this.closed) return ''
    const lines = [`  ${this.text}`]
    if (this.note) lines.push(`  ${dim.render(this.note)}`)
    if (this.input) lines.push(field(this.width, this.input))
    if (this.items) lines.push('', ...this.items.map((item, i) => this.item(item, i)))
    return page(header(this.width, this.title), lines.join('\n'), keys(this.hint))
  }

  item(item, i) {
    return i === this.at ? `  ${ice.render('›')} ${bold.render(item)}` : `    ${item}`
  }
}

class Wait {
  constructor() {
    this.spinner = spinner.create({ frames: spinner.dots })
    this.width = WIDTH
    this.closed = false
    this.stopped = false
  }

  init() {
    return this.spinner.init()
  }

  update(msg) {
    if (msg.type === 'resize') this.width = fit(msg.width)
    if (msg.type === 'spinner.tick') return [this, this.spinner.update(msg)[1]]
    if (msg.type === 'closed') this.closed = true
    if (msg.type === 'key' && msg.is('ctrl+c', 'esc', 'alt+escape')) this.stopped = true
    return [this, this.closed || this.stopped ? quit : null]
  }

  view() {
    if (this.closed || this.stopped) return ''
    return page(
      header(this.width),
      `  ${ice.render(this.spinner.view())} ${dim.render('Opening…')}`
    )
  }
}

export async function ask(question) {
  const model = new Ask(question)
  await show(model)
  return model.answer
}

export async function wait(work) {
  if (!tty.isTTY(0) || !tty.isTTY(1)) return work
  const model = new Wait()
  let program = null
  const shown = show(model, (opened) => (program = opened))
  shown.then(() => model.stopped && process.exit(0))
  try {
    return await work
  } finally {
    program.send({ type: 'closed' })
    await shown
  }
}

export async function show(model, onopen = noop) {
  const program = new tui.Program(model, { altScreen: false, ...terminal() })
  onopen(program)
  try {
    await program.run()
  } finally {
    program.input?.destroy()
    program.output?.destroy()
  }
}

function terminal() {
  if (os.platform() === 'win32') return {}
  const open = () => fs.openSync('/dev/tty', 'r+')
  return { input: new tty.ReadStream(open()), output: new tty.WriteStream(open()) }
}

function noop() {}
