import test from 'brittle'
import os from 'bare-os'

import { checkVersion, compare, pear } from '../src/pear.js'
import { makeTools } from './helpers/index.js'

const skip = os.platform() === 'win32'

test('compare: orders versions by number, not by text', (t) => {
  t.ok(compare('1.10.0', '1.9.0') > 0)
  t.ok(compare('1.9.9', '2.0.0') < 0)
  t.ok(compare('1.0.1', '1.0.0') > 0)
})

test('compare: equal versions give zero', (t) => {
  t.is(compare('3.8.1', '3.8.1'), 0)
})

test('pear: finds each event by its tag', { skip }, async (t) => {
  await makeTools(t, {
    pear: `echo 'Loading'\necho '{"tag":"info","data":{"a":1}}'\nprintf '{"tag":"final","data":{"b":2}}'`
  })
  const find = await pear('info', [])
  t.alike([find('info'), find('final'), find('none')], [{ a: 1 }, { b: 2 }, undefined])
})

test('pear: fails with the reason pear gave', { skip }, async (t) => {
  await makeTools(t, {
    pear: `echo '{"tag":"error","data":{"message":"Error: No peers\\\\n at x"}}'`
  })
  await t.exception(pear('info', []), /^Error: No peers$/)
})

test('pear: says what to do when too few computers have the release', { skip }, async (t) => {
  await makeTools(t, {
    pear: `echo '{"tag":"error","data":{"message":"SOURCE_CORE_INSUFFICIENT_PEERS: Source core is not well seeded (1/2 peers)"}}'`
  })
  await t.exception(pear('multisig verify', []), /one more/)
})

test('pear: fails with what pear printed when it stops', { skip }, async (t) => {
  await makeTools(t, { pear: 'echo broken >&2\nexit 3' })
  await t.exception(pear('info', []), /broken/)
})

test('pear: tells how to install it when it is missing', { skip }, async (t) => {
  await makeTools(t, {}, '/nowhere')
  await t.exception(async () => pear('info', []), /not installed/)
  await t.exception(checkVersion(), /not installed/)
})

test('checkVersion: refuses an old pear', { skip }, async (t) => {
  await makeTools(t, { pear: 'echo SemVer=3.8.0' })
  await t.exception(checkVersion(), /or newer/)
  await makeTools(t, { pear: 'echo SemVer=3.10.0' })
  await t.execution(checkVersion())
})
