import test from 'brittle'

import { update } from '../src/update.js'

const dir = '/global/@cero-base/cli'

function makeNpm(latest) {
  const calls = []
  const npm = async (args) => {
    calls.push(args)
    return { root: '/global', view: latest }[args[0]]
  }
  const installed = () => calls.some(([command]) => command === 'install')
  return { npm, calls, installed }
}

test('update: does nothing outside the global folder', async (t) => {
  const { npm, calls } = makeNpm('2.0.0')
  t.is(await update('1.0.0', { npm, dir: '/work/cli' }), null)
  t.alike(calls, [['root', '-g']])
})

test('update: does nothing on the latest version', async (t) => {
  const { npm, installed } = makeNpm('1.0.0')
  t.is(await update('1.0.0', { npm, dir }), null)
  t.absent(installed())
})

test('update: installs a newer version without its scripts', async (t) => {
  const { npm, calls } = makeNpm('1.10.0')
  t.is(await update('1.9.0', { npm, dir }), '1.10.0')
  t.alike(calls.at(-1), ['install', '-g', '--ignore-scripts', '@cero-base/cli@1.10.0'])
})

test('update: ignores a version that is not one', async (t) => {
  for (const latest of ['', 'latest', '9.0.0 --force', '9.0.0-beta', '9.0']) {
    const { npm, installed } = makeNpm(latest)
    t.is(await update('1.0.0', { npm, dir }), null, JSON.stringify(latest))
    t.absent(installed())
  }
})
