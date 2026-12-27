import test from 'brittle'
import os from 'bare-os'
import path from 'bare-path'

import { Ask } from '../src/screen.js'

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

test('ask: shows where each project is, short enough to fit', (t) => {
  const items = [
    { text: 'Chat', detail: 'live', dir: path.join(os.homedir(), 'work', 'chat') },
    { text: 'Deep', dir: path.join(path.sep, 'x'.repeat(90), 'deep') }
  ]
  const rows = new Ask({ items, hint: 'enter open' })
    .view()
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split('\n')
  t.ok(rows.some((row) => row.trim() === path.join('~', 'work', 'chat')))
  const deep = rows.find((row) => row.includes('…'))
  t.ok(deep.endsWith('deep') && deep.length <= 60)
})
