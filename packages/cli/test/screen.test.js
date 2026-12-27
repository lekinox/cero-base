import test from 'brittle'
import os from 'bare-os'
import path from 'bare-path'
import tui from 'bare-tui'

import { Ask, place, run } from '../src/screen.js'

function press(ask, key, sequence = key) {
  ask.update({ type: 'key', sequence, name: key, is: (...names) => names.includes(key) })
}

test('ask: enter takes the value shown', (t) => {
  const ask = new Ask({ text: 'Your name', value: 'laptop', hint: '' })
  t.ok(ask.view().includes('aptop'))
  press(ask, 'enter')
  t.is(ask.answer, 'laptop')
  t.is(ask.view(), '')
})

test('ask: a typed value replaces it', (t) => {
  const ask = new Ask({ text: 'Your name', value: 'laptop', hint: '' })
  ask.input.setValue(' JB ')
  press(ask, 'enter')
  t.is(ask.answer, 'JB')
})

test('ask: the arrows choose, and stop at the ends', (t) => {
  const ask = new Ask({ text: 'Which app?', items: [{ text: 'a' }, { text: 'b' }], hint: '' })
  for (const key of ['up', 'down', 'down', 'enter']) press(ask, key)
  t.is(ask.answer, 1)
})

test('ask: esc gives no answer', (t) => {
  const ask = new Ask({ text: 'Set up releases?', hint: '' })
  press(ask, 'esc')
  t.is(ask.answer, null)
})

test('ask: a secret is never shown, and cannot be empty', (t) => {
  const ask = new Ask({ text: 'Password', secret: true, hint: '' })
  press(ask, 'enter')
  t.absent(ask.closed)
  for (const key of ' pw ') press(ask, key)
  t.absent(ask.view().includes('pw'))
  press(ask, 'enter')
  t.is(ask.answer, ' pw ')
})

test('ask: a long invite stays inside its box', (t) => {
  const ask = new Ask({ text: 'Paste the invite', write: true, hint: '' })
  for (const key of 'x'.repeat(200) + 'end') press(ask, key)
  const lines = ask
    .view()
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split('\n')
  t.ok(lines.some((line) => line.includes('xend')))
  t.ok(lines.every((line) => line.length <= lines[1].length))
  press(ask, 'enter')
  t.is(ask.answer.length, 203)
})

test('ask: only ctrl-c closes everything', (t) => {
  const esc = new Ask({ hint: '', items: [{ text: 'a' }] })
  press(esc, 'esc')
  t.absent(esc.quit)
  const all = new Ask({ hint: '', items: [{ text: 'a' }] })
  press(all, 'ctrl+c')
  t.ok(all.quit)
})

test('ask: a row cannot write to the terminal, and what needs you follows changes', (t) => {
  let detail = '…'
  const items = () => [{ text: 'Chat\x1b[2J', detail }]
  const ask = new Ask({ items, hint: '' })
  t.absent(ask.view().includes('\x1b[2J'))
  detail = 'your signature is needed'
  t.ok(ask.view().includes(detail))
})

test('ask: the logo shows where it fits, and the small one where it does not', (t) => {
  const ask = new Ask({ logo: '4.2.1', items: [{ text: 'Chat' }], hint: '' })
  const shown = (width, height) => {
    ask.update({ type: 'resize', width, height })
    const view = ask.view()
    t.ok(view.includes('4.2.1') && view.includes('Chat'), `${width}x${height}`)
    const lines = view.replace(/\x1b\[[0-9;]*m/g, '').split('\n')
    t.ok(lines.every((line) => line.length <= width) && lines.length <= height)
    return view.includes('▟█▛')
  }
  t.ok(shown(80, 24))
  t.ok(shown(50, 24))
  t.absent(shown(49, 24))
  t.absent(shown(80, 10))
})

test('ask: headings are not something to select', (t) => {
  const items = [
    { text: 'Chat', heading: 'Projects' },
    { text: 'Name', heading: 'Settings' }
  ]
  const ask = new Ask({ items, hint: '' })
  const rows = ask.view().split('\n')
  const at = (text) => rows.findIndex((row) => row.includes(text))
  t.ok(at('Projects') < at('Chat') && at('Chat') < at('Settings') && at('Settings') < at('Name'))
  press(ask, 'down')
  press(ask, 'enter')
  t.is(ask.answer, 1)
})

test('place: short enough to fit, with ~ for home', (t) => {
  t.is(place(path.join(os.homedir(), 'chat'), 40), path.join('~', 'chat'))
  const deep = place(path.join(path.sep, 'x'.repeat(90), 'deep'), 40)
  t.ok(deep.startsWith('…') && deep.endsWith('deep') && deep.length === 40)
})

test('run: esc does not wait long, and arrows still work', async (t) => {
  let feed = null
  const input = { on: (name, fn) => (feed = fn), removeListener() {} }
  const output = { write() {} }
  const ask = new Ask({ items: [{ text: 'One' }, { text: 'Two' }], hint: '' })
  const program = new tui.Program(ask, { input, output, altScreen: false })
  const running = run(program)
  t.is(program._decoder._escapeDelay, 15)
  feed(Buffer.from('\x1b[B'))
  feed(Buffer.from('\r'))
  await running
  t.is(ask.answer, 1)
})

test('stress: with 60 projects the selected one is on screen', (t) => {
  const items = Array.from({ length: 60 }, (_, i) => ({ text: `Project ${i}` }))
  const ask = new Ask({ items, hint: '' })
  for (let i = 0; i < 45; i++) press(ask, 'down')
  t.ok(ask.view().includes('Project 45'))
  t.ok(ask.view().split('\n').length <= 24)
})
