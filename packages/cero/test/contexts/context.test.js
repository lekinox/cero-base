import test from 'brittle'
import EventEmitter from 'events'
import { Context } from '../../src/contexts/context.js'
import { root, room } from '../mocks/context.js'
import { waitFor } from '../utils.js'
import { resource } from '../mocks/resource.js'

function put(ctx, table, row) {
  return ctx.database.put(table, row)
}

function get(ctx, table, id) {
  return ctx.database.get(table, id)
}

function invite(ctx, opts) {
  return ctx.pair.invite(opts)
}

function nearby(ctx, on) {
  const { database, device } = ctx
  database.put('log', { id: 'nearby' })
  device.bluetooth = on
}

test('one operator, any context', (t) => {
  for (const ctx of [root(), room()]) {
    put(ctx, 'notes', { id: 'a', text: 'hi' })
    t.alike(get(ctx, 'notes', 'a'), { id: 'a', text: 'hi' })
  }
})

test('one verb, two kinds: the difference lives in the resource', (t) => {
  t.alike(invite(root()), { for: 'a device', role: 'owner' })
  t.alike(invite(room(), { role: 'admin' }), { for: 'a member', role: 'admin' })
})

test('a context that cannot says so, before anything is done', (t) => {
  const it = room()
  t.exception(() => nearby(it, true), /INVALID: no device/)
  t.is(get(it, 'log', 'nearby'), null)

  const me = root()
  nearby(me, true)
  t.is(me.device.bluetooth, true)
})

test('a device without a root context keeps its own data refs', (t) => {
  const refs = { nearby: { kind: 'collection' }, topics: { kind: 'collection' } }
  const database = { refs }
  const ctx = new Context('local', { database, device: {} })
  t.is(ctx.nearby.store, database)
  t.is(ctx.topics.store, database)
})

test('a context takes its fixed resources and no other', (t) => {
  t.exception(() => new Context('me', { bluetooth: {} }), /INVALID: not a resource: bluetooth/)
})

test('a context closes only the resources still owned, in reverse order', async (t) => {
  const ctx = new Context('me')
  await ctx.ready()
  const closed = []
  const resources = ['a', 'b', 'c'].map((id) => {
    const part = new EventEmitter()
    part.destroy = () => {
      closed.push(id)
      part.emit('close')
    }
    return ctx.own(part)
  })
  resources[1].destroy()
  await ctx.close()
  t.alike(closed, ['b', 'c', 'a'])
})

test('an operator is tested alone, against a fake resource', (t) => {
  const asked = []
  invite(new Context('me', { pair: { invite: (opts) => asked.push(opts) } }), {
    role: 'reader'
  })
  t.alike(asked, [{ role: 'reader' }])
})

test('a verb by its name, as a UI process asks for it', (t) => {
  const verbs = new Map([put, get, invite, nearby].map((fn) => [fn.name, fn]))
  t.alike(verbs.get('invite')(root()), { for: 'a device', role: 'owner' })
})

test('four moments, and each reaches every resource: in order to start, the other way to stop', async (t) => {
  const said = []
  const resources = { database: resource('database', said), pair: resource('pair', said) }
  const ctx = new Context('me', resources)

  await ctx.ready()
  await ctx.suspend()
  await ctx.suspend()
  await ctx.resume()
  await ctx.resume()
  await ctx.close()

  t.alike(said, [
    'open database',
    'open pair',
    'suspend pair',
    'suspend database',
    'resume database',
    'resume pair',
    'close pair',
    'close database'
  ])
})

test('a resume asked while a suspend runs waits for it, and one asked before it began cancels it', async (t) => {
  const said = []
  const slow = Promise.withResolvers()
  const database = resource('database', said)
  database.suspend = async () => {
    await slow.promise
    said.push('suspend database')
  }
  const ctx = new Context('me', { database, pair: resource('pair', said) })
  await ctx.ready()

  const suspending = ctx.suspend()
  await waitFor(() => said.includes('suspend pair'))
  const resuming = ctx.resume()
  slow.resolve()
  await Promise.all([suspending, resuming])
  t.alike(said.slice(2), ['suspend pair', 'suspend database', 'resume database', 'resume pair'])
  t.absent(ctx.suspended, 'awake at the end')

  said.length = 0
  await Promise.all([ctx.suspend(), ctx.resume()])
  t.alike(said, [], 'asked back awake before it began, it never slept')
  t.absent(ctx.suspended)
  await ctx.close()
})

test('a resource that fails to open leaves nothing open: the ones before it close again', async (t) => {
  const said = []
  const broken = { ready: () => Promise.reject(new Error('no disk')) }
  const ctx = new Context('me', { database: resource('database', said), pair: broken })

  await t.exception(ctx.ready(), /no disk/)
  t.alike(said, ['open database', 'close database'])
})

test('a resource that fails to close still lets the rest close, and the close says so', async (t) => {
  const said = []
  const stuck = { close: () => Promise.reject(new Error('disk full')) }
  const ctx = new Context('me', { database: resource('database', said), pair: stuck })
  await ctx.ready()

  await t.exception(ctx.close(), /disk full/)
  t.alike(
    said,
    ['open database', 'close database'],
    'what it held before the one that failed is closed'
  )
})

test('a resource that fails to suspend still lets the rest suspend, and the suspend says so', async (t) => {
  const said = []
  const heard = []
  const stuck = (name) => ({ suspend: () => Promise.reject(new Error(name + ' awake')) })
  const resources = {
    database: resource('database', said),
    pair: stuck('pair'),
    shared: stuck('shared')
  }
  const ctx = new Context('me', resources, { onerror: (err) => heard.push(err.message) })
  await ctx.ready()

  await t.exception(ctx.suspend(), /shared awake/)
  t.alike(heard, ['pair awake'], 'a second failure is reported')
  t.alike(said, ['open database', 'suspend database'], 'what it held before them sleeps')
  await ctx.resume()
  t.is(said.at(-1), 'resume database', 'and it wakes')
  await ctx.close()
})

test('an open that fails says its own error; a close that fails after it is reported', async (t) => {
  const heard = []
  const stuck = { refs: {}, close: () => Promise.reject(new Error('disk full')) }
  const broken = { ready: () => Promise.reject(new Error('no disk')) }
  const onerror = (err) => heard.push(err.message)
  const ctx = new Context('me', { database: stuck, pair: broken }, { onerror })

  await t.exception(ctx.ready(), /no disk/)
  t.alike(heard, ['disk full'])
})

test('trace: each moment says one line, naming its context, and only when it happens', async (t) => {
  const lines = []
  const ctx = new Context('me', {}, { ontrace: (line) => lines.push(line) })

  await ctx.ready()
  await ctx.suspend()
  await ctx.suspend()
  await ctx.resume()
  await ctx.close()

  t.alike(lines, [
    { what: 'open', context: 'me' },
    { what: 'suspend', context: 'me' },
    { what: 'resume', context: 'me' },
    { what: 'close', context: 'me' }
  ])
})

test('a table takes no name the context has: a resource it holds, or a member of its own', (t) => {
  const database = (name) => ({ refs: { [name]: {} } })
  t.exception(
    () => new Context('me', { pair: resource('pair', []), database: database('pair') }),
    /INVALID/
  )
  t.exception(() => new Context('me', { database: database('trace') }), /INVALID/)
  const ctx = new Context('room', { database: database('pair') })
  t.is(ctx.pair.name, 'pair', 'one this kind never holds is its table')
})
