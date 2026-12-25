import test from 'brittle'

import { Seeds } from '../src/seeds.js'

function makeSeeds() {
  const running = new Map()
  const seeds = new Seeds((command, [link], { onevent }) => {
    const { promise, resolve } = Promise.withResolvers()
    running.set(link, onevent)
    return { done: promise, stop: () => running.delete(link) && resolve() }
  })
  return { seeds, running }
}

test('keep: every room stays online, and a shared link runs once', (t) => {
  const { seeds, running } = makeSeeds()
  seeds.keep('one', ['a', 'b'], noop)
  seeds.keep('two', ['b', 'c'], noop)
  t.alike([...running.keys()], ['a', 'b', 'c'])
  seeds.keep('one', ['a'], noop)
  t.alike([...running.keys()], ['a', 'b', 'c'])
  seeds.keep('two', ['c'], noop)
  t.alike([...running.keys()], ['a', 'c'])
})

test('keep: tells only the rooms of a link when its peers change', (t) => {
  const { seeds, running } = makeSeeds()
  const told = []
  seeds.keep('one', ['a'], () => told.push('one'))
  seeds.keep('two', ['b'], () => told.push('two'))
  const event = { tag: 'stats', data: { peers: 2 } }
  running.get('a')(event)
  running.get('a')(event)
  t.is(seeds.peers('a'), 2)
  t.is(seeds.peers('b'), 0)
  t.alike(told, ['one'])
})

test('close: stops all and starts nothing after', (t) => {
  const { seeds, running } = makeSeeds()
  seeds.keep('one', ['a'], noop)
  seeds.close()
  seeds.keep('two', ['b'], noop)
  t.is(running.size, 0)
})

function noop() {}
