import test from 'brittle'
import fs from 'bare-fs'
import path from 'bare-path'

import { read } from '../src/files.js'
import { makePear, makeProject, makeReady, toLink } from './helpers/index.js'

const calls = (pear, name) => pear.calls.filter(([command]) => command === name)

test('setup: writes pear.json and the upgrade link', async (t) => {
  const { project, signing } = await makeReady(t, makePear())
  t.alike(read(project.file), {
    multisig: { publicKeys: ['a', 'b', 'c'], namespace: 'chat', quorum: 2 }
  })
  t.is(read(path.join(project.dir, 'package.json')).upgrade, signing.link)
})

test('setup: refuses a bad quorum', async (t) => {
  const pear = makePear()
  const project = await makeProject(t, pear)
  for (const quorum of [0, 4, -1, NaN, 1.5]) {
    await t.exception(project.setup(['a', 'b', 'c'], quorum), /Choose from/, `${quorum}`)
  }
  t.absent(fs.existsSync(project.file))
})

test('setup: refuses an app that already updates from a link in use', async (t) => {
  const pear = makePear()
  const upgrade = toLink('old')
  pear.publish(upgrade, '0.9.0')
  const project = await makeProject(t, pear, { upgrade })
  const file = path.join(project.dir, 'package.json')
  const before = fs.readFileSync(file, 'utf8')
  await t.exception(project.setup(['a'], 1), /another link/)
  t.is(fs.readFileSync(file, 'utf8'), before)
  t.absent(fs.existsSync(project.file))
})

test('upload: refuses a version that is not newer than the live one', async (t) => {
  const pear = makePear()
  const { project, signing } = await makeReady(t, pear)
  for (const version of ['1.0.0', '1.1.0']) {
    pear.publish(signing.link, version)
    await t.exception(project.upload(signing), /Raise the version/, version)
  }
  t.is(calls(pear, 'build').length, 0)
})

test('upload: refuses an app older than package.json', async (t) => {
  const pear = makePear()
  const { project, signing } = await makeReady(t, pear)
  fs.utimesSync(path.join(project.dir, 'out/darwin-arm64/chat.app'), 1, 1)
  await t.exception(project.upload(signing), /older than package.json/)
  t.is(calls(pear, 'build').length, 0)
})

test('upload: refuses to drop a platform that is live', async (t) => {
  const pear = makePear()
  const { project, signing } = await makeReady(t, pear, { version: '1.1.0' })
  pear.publish(signing.link, '1.0.0', ['darwin-arm64', 'linux-x64'])
  await t.exception(project.upload(signing), /linux-x64 is missing/)
  t.is(calls(pear, 'build').length, 0)
})

test('upload: refuses with no app', async (t) => {
  const { project, signing } = await makeReady(t, makePear(), { hosts: [] })
  await t.exception(project.upload(signing), /No chat app/)
})

test('upload: gives the version and the source', async (t) => {
  const { project, signing } = await makeReady(t, makePear())
  const { release } = await project.links(signing.link)
  t.alike(await project.upload(signing), {
    version: '1.0.0',
    source: release.replace('pear://', 'pear://0.4.')
  })
})

test('upload: gives pear every app in out', async (t) => {
  const pear = makePear()
  const hosts = ['darwin-arm64', 'linux-x64', 'win32-x64']
  const { project, signing } = await makeReady(t, pear, { hosts })
  await project.upload(signing)
  const { targets } = await signing.info((await project.links(signing.link)).release)
  t.alike(targets, hosts)
})

test('upload: a first release starts from an empty production link', async (t) => {
  const pear = makePear()
  const { project, signing } = await makeReady(t, pear)
  await project.upload(signing)
  const [[, , , production]] = calls(pear, 'provision')
  t.is(production, signing.link.replace('pear://', 'pear://0.0.'))
})

test('upload: a later release starts from the live one', async (t) => {
  const pear = makePear()
  const { project, signing } = await makeReady(t, pear, { version: '1.1.0' })
  pear.publish(signing.link, '1.0.0')
  await project.upload(signing)
  const [[, , , production]] = calls(pear, 'provision')
  t.is(production, signing.link.replace('pear://', 'pear://0.4.'))
})

test('next: keeps a raised version, else raises the live one', async (t) => {
  const project = await makeProject(t, makePear(), { version: '1.9.0' })
  t.is(project.next('1.8.3'), '1.9.0')
  t.is(project.next('1.9.0'), '1.9.1')
  t.is(project.next('1.10.9'), '1.10.10')
})

test('raise: changes only the version in package.json', async (t) => {
  const project = await makeProject(t, makePear(), { upgrade: toLink('live') })
  project.raise('1.0.1')
  const pkg = { name: 'chat', version: '1.0.1', upgrade: toLink('live') }
  t.alike(read(path.join(project.dir, 'package.json')), pkg)
  t.alike(project.pkg, pkg)
})

test('setup: refuses a name another app has with the same signers', async (t) => {
  const pear = makePear()
  const { signing } = await makeReady(t, pear)
  pear.publish(signing.link, '1.0.0')
  const other = await makeProject(t, pear)
  await t.exception(other.setup(['c', 'b', 'a'], 2), /Another app/)
  t.absent(fs.existsSync(other.file))
})

test('setup: brings back a lost pear.json', async (t) => {
  const pear = makePear()
  const { project, signing } = await makeReady(t, pear)
  pear.publish(signing.link, '1.0.0')
  const before = read(project.file)
  fs.unlinkSync(project.file)
  await project.setup(['b', 'c', 'a'], 2)
  t.alike(read(project.file), before)
})

test('links: keeps its own, and makes new ones when it cannot write them', async (t) => {
  const pear = makePear()
  const { project, signing } = await makeReady(t, pear)
  const links = await project.links(signing.link)
  t.alike(await project.links(signing.link), links)
  pear.publish(links.release, '1.0.0', undefined, { writable: false })
  t.unlike(await project.links(signing.link), links)
})
