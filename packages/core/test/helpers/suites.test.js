import test from 'brittle'
import { spawnSync } from 'child_process'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { batches, schedule, complete, pack } from '../../../../scripts/suites.js'

const files = [
  'database/database.test.js',
  'network/network.test.js',
  'rpc/rpc.test.js',
  'helpers/index.js'
]

test('runner: a temporary build cannot register tests', async (t) => {
  const cwd = await t.tmp()
  const build = join(cwd, 'test', 'fixtures', '.build-tmp')
  mkdirSync(build, { recursive: true })
  writeFileSync(join(build, 'generated.test.js'), 'throw new Error("unexpected test")')

  const runner = new URL('../../../../scripts/test.js', import.meta.url).pathname
  const result = spawnSync('node', [runner, 'bare'], { cwd })
  t.is(result.status, 1)
  t.ok(result.stderr.toString().includes('No tests found'))
})

test('runner: every file runs once across CI jobs, with network timings kept separate', (t) => {
  const all = schedule('core', files, 3)
  const first = schedule('core', files, 3, '1/2')
  const second = schedule('core', files, 3, '2/2')
  t.alike([...first, ...second], all)
  t.alike(
    all.map(({ part }) => part),
    [0, 1, 2, 0]
  )
  t.alike(
    all.map(({ suite }) => suite.file),
    [
      'test/database/database.test.js',
      'test/database/database.test.js',
      'test/database/database.test.js',
      'test/rpc/rpc.test.js'
    ]
  )
  t.is(schedule('core', files, 1).length, 2, 'a serial run keeps both files whole')
  t.is(schedule('tools', files, 3).length, 3, 'only Core isolates network timings')
  t.is(
    schedule('core', ['constructor.test.js', 'rpc.test.js'], 2).length,
    2,
    'new files run by default'
  )
})

test('runner: the network phase runs only Core network cases and respects the worker limit', (t) => {
  const network = schedule('core', files, 3, 'network')
  t.alike(
    network.map(({ part }) => part),
    [0, 1, 2]
  )
  t.ok(network.every(({ suite }) => suite.file === 'test/network/network.test.js'))
  t.is(schedule('core', files, 1, 'network').length, 1)
  t.exception(() => schedule('cero', files, 2, 'network'), /No tests found/)
  t.exception(() => schedule('core', ['rpc/rpc.test.js'], 3, 'network'), /No tests found/)
})

test('runner: invalid or empty selections fail', (t) => {
  for (const jobs of [0, -1, 1.5, NaN]) t.exception(() => schedule('core', files, jobs))
  for (const shard of ['0/2', '2/1', '1/0', '1/a', '1/2/3', '1/9007199254740992']) {
    t.exception(() => schedule('core', files, 2, shard), /Invalid test shard/)
  }
  t.exception(() => schedule('core', files, 2, '3/3'), /No tests found/)
  t.exception(() => schedule('core', [], 1), /No tests found/)
})

test('runner: partitions must agree on registration and run the expected cases in order', (t) => {
  const suite = { count: 2 }
  const names = JSON.stringify([['a', 'b', 'c']])
  const tap = (...cases) =>
    cases.map((name, i) => `ok ${i + 1} - ${name} # time = 3ms\n`).join('') +
    `# tests = ${cases.length}/${cases.length} pass\n# asserts = 3/3 pass\n# time = 3ms\n\n# ok\n`
  const check = (suite, part, plan, output) => complete([{ suite, part }], plan, output)
  const group = [
    { suite, part: 0 },
    { suite: { count: 1 }, part: 0 }
  ]
  const plan = JSON.stringify([['a', 'b', 'c'], ['d']])
  t.ok(complete(group, plan, tap('a', 'c', 'd')))
  t.absent(complete(group, plan, tap('a', 'c', 'c')))
  t.absent(complete(group, plan, tap('a', 'c')))
  t.absent(complete(group, names, tap('a', 'c')))
  t.absent(complete(group, '[["a","b","c"],["d"],["e"]]', tap('a', 'c', 'd')))
  t.absent(complete(group, '[["a","b","c"],[]]', tap('a', 'c')))
  t.absent(complete([{ suite: { count: 2 }, part: 0 }], '[["a"]]', tap('a')))
  t.ok(check(suite, 0, names, tap('a', 'c')))
  t.ok(check(suite, 1, names, tap('b')))
  t.absent(check(suite, 0, names, tap('a')))
  t.absent(check(suite, 1, names, tap('b', 'b')))
  t.absent(check(suite, 0, names, tap('a', 'a')))
  t.absent(check(suite, 0, names, tap('c', 'a')))
  t.absent(check(suite, 1, '[["a","b"]]', tap('b')))
  t.absent(check(suite, 1, null, tap('b')))
  t.absent(check(suite, 1, names, ''))
  t.absent(check({ count: 1 }, 0, null, tap()))
  t.absent(check({ count: 1 }, 0, null, '# tests = 1/2 pass'))
  t.absent(check(suite, 1, names, tap('b', 'b').replace('2/2', '1/1')))
  const whole = { count: 1 }
  t.ok(check(whole, 0, null, tap('a')))
  t.absent(check(whole, 0, null, tap('a').replace('# ok', '')))
  t.absent(check(whole, 0, null, tap('a').replace('3/3', '2/3')))
  t.absent(check(whole, 0, null, tap('a').replace('1/1', '2/2')))
  t.absent(check({ count: 2 }, 0, '[', tap('a')))
})

test('runner: the shared pool runs each package once and keeps network tests separate', (t) => {
  const packages = { core: files, cero: ['cero/runtime.test.js'], tools: ['tap.test.js'] }
  const [main, network] = batches(packages, 2)
  const names = (queue) => queue.map(({ suite, part }) => [suite.pkg, suite.file, part])
  t.alike(names(main), [
    ['cero', 'test/cero/runtime.test.js', 0],
    ['cero', 'test/cero/runtime.test.js', 1],
    ['core', 'test/database/database.test.js', 0],
    ['core', 'test/database/database.test.js', 1],
    ['core', 'test/rpc/rpc.test.js', 0],
    ['tools', 'test/tap.test.js', 0]
  ])
  t.alike(names(network), [
    ['core', 'test/network/network.test.js', 0],
    ['core', 'test/network/network.test.js', 1]
  ])
  t.is(batches(packages, 1).flat().length, 5)
  t.exception(() => batches({ ...packages, tools: [] }, 2), /No tests found/)
})

test('runner: a worker imports each file once and leaves unlisted files alone', (t) => {
  const [main, network] = batches(
    {
      core: [...files, 'database/dispatch.test.js', 'unlisted.test.js'],
      cero: ['cero/runtime.test.js', 'handle/invites.test.js'],
      tools: ['tap.test.js']
    },
    24
  )
  const groups = pack(main, 8)
  t.ok(groups.length < main.length)
  t.is(groups.flat().length, main.length)
  t.is(new Set(groups.flat()).size, main.length)
  for (const group of groups) {
    t.is(new Set(group.map(({ suite }) => suite.file)).size, group.length)
  }
  t.ok(
    groups.find((group) => group.some(({ suite }) => suite.file === 'test/unlisted.test.js'))
      .length === 1
  )
  t.is(pack(network, 8).length, network.length)
})
