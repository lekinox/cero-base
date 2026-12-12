import test from 'brittle'
import c from 'compact-encoding'
import { Context } from '../../src/contexts/context.js'
import { Tasks } from '../../src/lib/tasks.js'
import { Storage } from '../mocks/storage.js'
import { context } from '../mocks/context.js'

async function saved(storage) {
  return (await storage.get('tasks')).data
}

// the task table, as a device's me.local['pending-tasks'] is
function table(store) {
  return { ctx: { trace() {} }, name: 'tasks', store }
}

function setup(t, work, local = new Storage()) {
  const a = context('a')
  const released = []
  const tasks = new Tasks({
    table: table(local),
    operations: { work },
    resolve: (id) => (id === 'a' ? a : null),
    release: (ctx) => released.push(ctx.id),
    onerror: (err) => t.fail(err.message)
  })
  return { tasks, local, a, released, work }
}

test('a task is saved before it starts, runs on the context it was asked on, and is gone once done', async (t) => {
  let rows = null
  const { tasks, local, a, released, work } = setup(t, async ({ database }, row) => {
    rows = await saved(local)
    return database.put('notes', row)
  })

  t.alike(await tasks.run(work, a, { id: 'n', text: 'hi' }), { id: 'n', text: 'hi' })
  t.alike(
    rows.map(({ op, scope, args }) => ({ op, scope, args })),
    [{ op: 'work', scope: 'a', args: c.encode(c.any, [{ id: 'n', text: 'hi' }]) }]
  )
  t.alike(await saved(local), [])
  t.alike(released, [], 'the caller keeps its context')
})

test('a task cut by a close runs again at the next launch, on its context found again by its id', async (t) => {
  let cut = null
  const first = setup(t, () => new Promise((resolve) => (cut = resolve)))
  const running = first.tasks.run(first.work, first.a, 'join')
  await new Promise((resolve) => setImmediate(resolve))

  await first.tasks.close()
  cut()
  await t.exception(running, /CLOSED/)
  t.is((await saved(first.local)).length, 1, 'its row outlives the close')

  const ran = []
  const next = setup(t, (ctx, name) => ran.push(ctx.id + ' ' + name), first.local)
  await next.tasks.ready()
  await next.tasks.flush()
  t.alike(ran, ['a join'])
  t.alike(next.released, ['a'], 'and let go after')
  t.alike(await saved(next.local), [])
})

test('the same task asked twice is one task, and both callers hear it', async (t) => {
  let release = null
  const gate = new Promise((resolve) => (release = resolve))
  let runs = 0
  const { tasks, local, a, work } = setup(t, async () => {
    runs++
    await gate
    return 'done'
  })

  const done = tasks.run(work, a)
  const again = tasks.run(work, a)
  await new Promise((resolve) => setImmediate(resolve))
  t.is((await saved(local)).length, 1, 'asked twice, one task')

  release()
  t.is(await done, 'done')
  t.is(await again, 'done', 'both callers hear it')
  t.is(runs, 1, 'and it ran once')
  t.alike(await saved(local), [])
})

test('flush waits for pending saves and releases their results on success or failure', async (t) => {
  const ran = []
  const { tasks, local, a, work } = setup(t, (ctx, value) => ran.push(value))
  const gate = Promise.withResolvers()
  const put = local.put.bind(local)
  local.put = async (name, row) => {
    await gate.promise
    if (c.decode(c.any, row.args)[0] === 'lost') throw new Error('lost')
    return put(name, row)
  }
  const done = tasks.run(work, a, 'kept')
  const lost = t.exception(tasks.run(work, a, 'lost'), /lost/)
  const flush = tasks.flush()
  gate.resolve()
  await flush
  t.alike(ran, ['kept'])
  t.alike(await saved(local), [])
  t.is(tasks._saving.size, 0)
  await Promise.all([done, lost])
})

test('trace: each task says one line, through the context it ran on', async (t) => {
  const lines = []
  const a = new Context('a', {}, { ontrace: (line) => lines.push(line) })
  const work = () => 'done'
  const tasks = new Tasks({
    table: table(new Storage()),
    operations: { work },
    onerror: (err) => t.fail(err.message)
  })

  await tasks.run(work, a)
  t.alike(lines, [{ what: 'task', context: 'a', op: 'work', out: 'done' }])
})

test('a task that fails is not kept: its caller hears, or the one place for errors', async (t) => {
  const heard = []
  const local = new Storage()
  await local.put('tasks', { op: 'work', scope: 'a', args: c.encode(c.any, ['left over']) })
  const a = context('a')
  const work = (ctx, name) => {
    throw new Error('lost ' + name)
  }
  const tasks = new Tasks({
    table: table(local),
    operations: { work },
    resolve: () => a,
    onerror: (err) => heard.push(err.message)
  })

  await tasks.ready()
  await tasks.flush()
  t.alike(heard, ['lost left over'])

  await t.exception(tasks.run(work, a, 'asked'), /lost asked/)
  t.alike(await saved(local), [])
})

test('a task asked for while suspended is saved, and starts at resume', async (t) => {
  const ran = []
  const { tasks, local, a, work } = setup(t, (ctx, name) => ran.push(name))

  tasks.suspend()
  const done = tasks.run(work, a, 'leave')
  await new Promise((resolve) => setImmediate(resolve))
  t.alike(ran, [])
  t.is((await saved(local)).length, 1, 'saved, not started')

  tasks.resume()
  await done
  t.alike(ran, ['leave'])
})

test('a task waiting on a suspend that a close cuts never runs, keeps its row, and its caller hears CLOSED', async (t) => {
  const ran = []
  const { tasks, local, a, work } = setup(t, (ctx, name) => ran.push(name))

  tasks.suspend()
  const done = tasks.run(work, a, 'leave')
  await new Promise((resolve) => setImmediate(resolve))
  await tasks.close()
  await t.exception(done, /CLOSED/)
  t.alike(ran, [], 'it never ran')
  t.is((await saved(local)).length, 1, 'its row stays for the next launch')
})

test('cancel: a running task stops, a saved one goes, and their callers hear CANCELLED', async (t) => {
  const { tasks, local, a, work } = setup(
    t,
    (ctx, name, signal) =>
      new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('stopped')))
      })
  )

  const running = t.exception(tasks.run(work, a, 'join'), /CANCELLED/, 'the running one')
  await new Promise((resolve) => setImmediate(resolve))
  tasks.suspend()
  const saved = t.exception(tasks.run(work, a, 'leave'), /CANCELLED/, 'the saved one')
  await new Promise((resolve) => setImmediate(resolve))

  t.is(
    await tasks.cancel(
      () => {},
      () => true
    ),
    false,
    'another operation cancels none of it'
  )
  t.is(await tasks.cancel(work, ([what]) => what === 'join'), true)
  t.is(await tasks.cancel(work, ([what]) => what === 'leave'), true)
  await Promise.all([running, saved])
  t.alike((await local.get('tasks')).data, [], 'no rows left')
  t.is(await tasks.cancel(work, () => true), false, 'nothing left to cancel')
})

test('a task found at launch whose context is gone ends quietly, and its row goes', async (t) => {
  const local = new Storage()
  const args = c.encode(c.any, [])
  await local.put('tasks', { id: 'gone', op: 'work', scope: 'nowhere', args })
  const ran = []
  const { tasks } = setup(t, (ctx) => ran.push(ctx.id), local)
  await tasks.ready()
  await tasks.flush()
  t.alike(ran, [], 'it runs on nothing')
  t.alike(await saved(local), [], 'and is not kept')
})

test('a release that fails goes to the one place for errors: the task keeps its result', async (t) => {
  const local = new Storage()
  const args = c.encode(c.any, [])
  await local.put('tasks', { id: 'kept', op: 'work', scope: 'a', args })
  const errors = []
  const a = context('a')
  const tasks = new Tasks({
    table: table(local),
    operations: { work: () => 'done' },
    resolve: () => a,
    release: () => Promise.reject(new Error('close failed')),
    onerror: (err) => errors.push(err.message)
  })
  await tasks.ready()
  const [task] = [...tasks._running.values()]
  t.is(await task.done, 'done', 'its result is its own')
  t.alike(errors, ['close failed'])
})
