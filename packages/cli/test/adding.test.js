import test from 'brittle'

import { Adding } from '../src/adding.js'

test('adding: copies on c, then asks about the device that shows up', async (t) => {
  const copied = []
  const adding = new Adding({ code: 'device-abc', copied: async (text) => copied.push(text) > 0 })
  t.ok(adding.view().includes('c copy'))
  adding.update(await press(adding, 'c')[1]())
  t.alike(copied, ['npx @cero-base/cli join device-abc'])
  t.ok(adding.view().includes('Copied'))
  press(adding, 'enter')
  t.absent(adding.closed, 'nothing to say yes to yet')
  adding.update({ type: 'request', request: { id: 'abcdefghijklmnop' } })
  adding.update({ type: 'request', request: { id: 'zzzzzzzzzzzzzzzz' } })
  t.ok(adding.view().includes('abcdefghijkl'), 'a later one does not take its place')
  press(adding, 'enter')
  t.ok(adding.answer)
  t.is(adding.request.id, 'abcdefghijklmnop')
})

test('adding: esc says no', (t) => {
  const adding = new Adding({ code: 'device-abc' })
  adding.update({ type: 'request', request: { id: 'abcdefghijklmnop' } })
  press(adding, 'esc')
  t.is(adding.answer, false)
  t.is(adding.view(), '')
})

function press(model, key) {
  return model.update({ type: 'key', sequence: key, is: (...names) => names.includes(key) })
}
