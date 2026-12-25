import test from 'brittle'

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
  const ask = new Ask({ text: 'Which app?', items: ['a', 'b'], hint: '' })
  for (const key of ['up', 'down', 'down', 'enter']) press(ask, key)
  t.is(ask.answer, 1)
})

test('ask: esc gives no answer', (t) => {
  const ask = new Ask({ text: 'Set up releases?', hint: '' })
  press(ask, 'esc')
  t.is(ask.answer, null)
})
