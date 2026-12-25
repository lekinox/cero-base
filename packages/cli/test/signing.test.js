import test from 'brittle'

import { makePear, makeSigning, toVerlink } from './helpers/index.js'

const source = toVerlink('release')
const DAMAGED = ['$(id)', 'a;b', 'a b', 'a\nb', '`id`', '--config', '-x', '']

async function makeRelease(t, opts) {
  const pear = makePear()
  pear.publish(source.replace('0.4.', ''), '1.0.0')
  const signing = await makeSigning(t, pear, opts)
  const release = { source, request: await signing.request(source) }
  return { pear, signing, release }
}

test('publish: refreshes the live link, checks, then commits', async (t) => {
  const { pear, signing, release } = await makeRelease(t)
  const signatures = ['request1bya', 'request1byb']
  pear.calls.length = 0
  await signing.publish(release, signatures, 2)
  t.alike(pear.calls, [
    ['info', signing.link],
    ['multisig verify', signing.config, source, release.request, ...signatures],
    ['multisig commit', signing.config, source, release.request, ...signatures]
  ])
})

test('verify: refuses a release for another app', async (t) => {
  const { pear, signing } = await makeRelease(t)
  const other = await makeSigning(t, pear, { namespace: 'other' })
  const request = await other.request(source)
  await t.exception(signing.verify({ source, request }), /another app/)
})

test('verify: refuses a damaged source without calling pear', async (t) => {
  const { pear, signing, release } = await makeRelease(t)
  pear.calls.length = 0
  const sources = [...DAMAGED, source.slice(0, -1), `${source}\n`, `${source};id`, `-${source}`]
  for (const bad of sources) {
    await t.exception(signing.verify({ ...release, source: bad }), /damaged/, JSON.stringify(bad))
  }
  t.is(pear.calls.length, 0)
})

test('verify: refuses a damaged request without calling pear', async (t) => {
  const { pear, signing } = await makeRelease(t)
  pear.calls.length = 0
  for (const request of [...DAMAGED, null, undefined]) {
    await t.exception.all(
      signing.verify({ source, request }),
      /damaged/,
      `${JSON.stringify(request)}`
    )
  }
  t.is(pear.calls.length, 0)
})

test('verify: refuses a damaged signature without calling pear', async (t) => {
  const { pear, signing, release } = await makeRelease(t)
  pear.calls.length = 0
  for (const bad of DAMAGED) {
    await t.exception(signing.verify(release, [bad]), /damaged/, JSON.stringify(bad))
  }
  t.is(pear.calls.length, 0)
})

test('collect: ignores bad signatures', async (t) => {
  const { signing, release } = await makeRelease(t)
  const rows = ['wrong', 'request1bya', '--config', 'request1byb'].map((signature) => ({
    signature
  }))
  t.alike(await signing.collect(release, rows), ['request1bya', 'request1byb'])
})

test('collect: counts a repeated signature once', async (t) => {
  const { signing, release } = await makeRelease(t)
  const rows = [{ signature: 'request1bya' }, { signature: 'request1bya' }]
  t.alike(await signing.collect(release, rows), ['request1bya'])
})

test('collect: takes a signature again after pear failed once', async (t) => {
  const { pear, signing, release } = await makeRelease(t)
  const rows = [{ signature: 'request1bya' }]
  const verify = pear.commands['multisig verify']
  pear.commands['multisig verify'] = () => {
    throw new Error('offline')
  }
  t.alike(await signing.collect(release, rows), [])
  pear.commands['multisig verify'] = verify
  t.alike(await signing.collect(release, rows), ['request1bya'])
})

test('collect: never counts a signature of another release', async (t) => {
  const { pear, signing, release } = await makeRelease(t)
  const rows = [{ signature: 'request1bya' }]
  await signing.collect(release, rows)
  const next = toVerlink('next')
  pear.publish(next.replace('0.4.', ''), '1.1.0')
  const request = await signing.request(next)
  t.alike(await signing.collect({ source: next, request }, rows), [])
})

test('collect: a second signature of one person counts once the first is gone', async (t) => {
  const { signing, release } = await makeRelease(t)
  const [first, second] = [{ signature: 'request1bya' }, { signature: 'request1byax2' }]
  t.alike(await signing.collect(release, [first, second]), ['request1bya'])
  t.alike(await signing.collect(release, [second]), ['request1byax2'])
})

test('publish: refuses with too few signatures and never commits', async (t) => {
  const { pear, signing, release } = await makeRelease(t)
  await t.exception(signing.publish(release, ['request1bya'], 2), /missing/)
  t.absent(pear.calls.some(([command]) => command === 'multisig commit'))
})

test('publish: commits with enough signatures', async (t) => {
  const { pear, signing, release } = await makeRelease(t)
  await signing.publish(release, ['request1bya', 'request1byb'], 2)
  const { version } = await signing.info(signing.link)
  t.is(version, '1.0.0')
  t.is(pear.calls.filter(([command]) => command === 'multisig commit').length, 1)
})
