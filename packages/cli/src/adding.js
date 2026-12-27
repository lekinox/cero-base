import tui from 'bare-tui'

import { copy } from './clipboard.js'
import { command, dim, fit, header, ice, keys, page } from './screen.js'

const { quit } = tui

export class Adding {
  constructor({ code, copied = copy }) {
    this.code = code
    this.copy = copied
    this.copied = false
    this.request = null
    this.answer = null
    this.width = 60
    this.quit = false
    this.closed = false
  }

  update(msg) {
    if (msg.type === 'resize') this.width = fit(msg.width)
    if (msg.type === 'copied') this.copied = msg.ok
    if (msg.type === 'request') this.request ||= msg.request
    if (msg.type !== 'key') return [this, null]
    if (msg.is('ctrl+c')) this.quit = true
    if (msg.is('ctrl+c', 'esc', 'alt+escape')) return [this, this.close(false)]
    if (this.request) return [this, msg.is('enter') ? this.close(true) : null]
    if (!msg.is('c')) return [this, null]
    return [this, async () => ({ type: 'copied', ok: await this.copy(command(this.code)) })]
  }

  close(answer) {
    this.answer = answer
    this.closed = true
    return quit
  }

  view() {
    if (this.closed) return ''
    const top = header(this.width, 'Add a device')
    if (this.request) {
      const text = `  Does your other device show ${ice.render(short(this.request.id))}?`
      return page(top, text, keys('enter yes · esc no'))
    }
    const text = `${command(this.code).slice(0, this.width - 6)}…`
    const hint = this.copied ? ice.render('✔ Copied') : dim.render('c copy')
    return page(
      top,
      `  Run this on your other device\n  ${text}`,
      `  ${hint}${dim.render(' · esc back')}`
    )
  }
}

export function short(id) {
  return id.slice(0, 12)
}
