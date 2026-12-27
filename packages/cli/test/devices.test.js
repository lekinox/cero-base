import fs from 'bare-fs'
import path from 'bare-path'
import test from 'brittle'
import z32 from 'z32'
import { cero } from '@cero-base/cero'

import { Devices } from '../src/devices.js'
import { Keys } from '../src/keys.js'
import {
  asking,
  link,
  makePear,
  makeProject,
  makeRoom,
  makeRooms,
  makeSession,
  toVerlink,
  waitFor
} from './helpers/index.js'
import { Project } from '../src/project.js'

test('link: the same person, projects and key on another device', async (t) => {
  const { main, other, rooms } = await makeDevices(t)
  await link(main, other)
  t.is(other.home.name, 'alice')
  t.is(other.home.me.id, main.home.me.id)
  t.is(other.keys.key, main.keys.key)
  await other.keys.check('secret')
  t.alike((await main.devices.list()).map(({ here }) => here).sort(), [false, true])
  const [{ id }] = await waitFor(async () => {
    const list = await other.home.list()
    return list.length && list
  })
  await other.home.enter({ id })
  t.ok(other.home.owner, 'it can release too')
  t.is(rooms[0].people.length, 2, 'still one alice')
})

test('link: a lost device is locked out, and can be added again', async (t) => {
  const { main, other } = await makeDevices(t)
  await link(main, other)
  const [lost] = (await main.devices.list()).filter(({ here }) => !here)
  await main.devices.remove(lost.id)
  t.is((await main.devices.list()).length, 1)
  await main.home.setName('Alice B')
  await link(main, other)
  t.is(other.home.name, 'Alice B')
  t.is((await main.devices.list()).length, 2)
})

test('link: never replaces a key that is already there', async (t) => {
  const { main, other } = await makeDevices(t)
  await other.keys.create('mine')
  const { key } = other.keys
  await t.exception(link(main, other), /already has another key/)
  t.is(other.keys.key, key)
  await other.keys.check('mine')
})

test('link: works before there is a key', async (t) => {
  const { main, other } = await makeDevices(t, { key: false })
  await link(main, other)
  t.absent(other.keys.key)
})

test('link: a no keeps both as they were', async (t) => {
  const { main, other } = await makeDevices(t)
  const { id } = other.home.me
  const code = await main.devices.invite()
  const linked = other.devices.link(code, () => {})
  linked.catch(() => {})
  await main.devices.decline(await asking(main))
  await t.exception(linked)
  t.is(other.home.me.id, id)
  t.absent(other.keys.key)
  t.is((await main.devices.list()).length, 1)
})

test('link: the key is sent sealed, and nothing of it stays', async (t) => {
  const { main, other } = await makeDevices(t)
  const seen = []
  const { me } = main.home
  const stream = cero.watch(me.handovers)
  stream.on('data', ({ data }) => seen.push(...data))
  await link(main, other)
  await waitFor(async () => !(await cero.get(me.handovers)).data.length)
  stream.destroy()
  const secret = main.keys.pack()
  const sent = seen.filter(({ sealed }) => sealed).map(({ sealed }) => z32.decode(sealed))
  t.ok(sent.length)
  t.absent(sent.some((bytes) => Buffer.from(bytes).includes(secret.subarray(40, 80))))
})

test('accept: the key only goes to the device that was asked about', async (t) => {
  const { main, other } = await makeDevices(t)
  const { me } = main.home
  const mallory = z32.encode(Buffer.alloc(32, 1))
  await cero.put(me.handovers, { id: 'mallory', box: mallory })
  await link(main, other)
  t.is(other.keys.key, main.keys.key)
  const { data } = await cero.get(me.handovers, 'mallory')
  t.is(data.box, mallory, 'never answered')
  t.absent(data.sealed)
})

test('folder: an old one never changes who signs, and still signs', async (t) => {
  const { main, other } = await makeDevices(t)
  await link(main, other)
  const pear = makePear()
  const project = await makeProject(t, pear)
  const mine = await makeSession(t, { room: main.home, project, pear, key: 'ka' })
  await main.home.addKey('ka')
  await mine.setup(['ka', 'kb'], 1)
  const dir = await t.tmp()
  const copyOver = () => {
    for (const name of ['pear.json', 'package.json']) {
      fs.copyFileSync(path.join(project.dir, name), path.join(dir, name))
    }
  }
  copyOver()
  const home = await t.tmp()
  const folder = () => new Project({ dir, home, pear })
  const { id } = await waitFor(async () => (await other.home.list())[0])
  await other.home.enter({ id })
  await waitFor(() => other.home.config?.quorum === 1)
  const second = await makeSession(t, { room: other.home, project: folder(), pear, key: 'ka' })
  t.ok(second.owner, 'a folder that is up to date can release')

  await mine.setup(['ka', 'kb'], 2)
  await waitFor(() => other.home.config.quorum === 2)
  await second.sync()
  t.absent(second.owner)
  t.ok(second.behind)
  t.is(main.home.config.quorum, 2, 'the old folder did not put its own back')
  t.is(second.signer, true)

  copyOver()
  await second.attach(folder())
  t.ok(second.owner)

  await main.home.release({ version: '1.0.1', source: toVerlink('one'), request: 'req' })
  await waitFor(() => other.home.latest)
  await second.sync().catch(() => {})
  t.ok(second.behind, 'a newer release is on its way from the other device')
  t.is(second.step, 'sign')
})

async function makeDevices(t, { key = true } = {}) {
  const { testnet, rooms } = await makeRooms(t, 'bob')
  const main = await makeDevice(t, rooms[0])
  if (key) await main.keys.create('secret')
  const other = await makeDevice(t, await makeRoom(t, testnet, null))
  return { main, other, rooms, testnet }
}

async function makeDevice(t, home) {
  const keys = new Keys(path.join(await t.tmp(), '.pear'))
  return { home, keys, devices: new Devices({ home, keys, limit: 15000 }) }
}
