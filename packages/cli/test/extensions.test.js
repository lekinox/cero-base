import test from 'brittle'
import { cero } from '@cero-base/cero'

import { makeRooms, waitFor } from './helpers/index.js'

test('rules: a guest cannot write the config', async (t) => {
  const { rooms } = await makeRooms(t, 'bob')
  const config = { publicKeys: ['kb'], namespace: 'chat', quorum: 1 }
  await t.exception(rooms[1].setConfig(config), /REFUSED/)
  await t.execution(rooms[0].setConfig(config))
})

test('rules: a guest cannot write a release', async (t) => {
  const { rooms } = await makeRooms(t, 'bob')
  const release = { version: '1.0.0', source: 'src' }
  await t.exception(rooms[1].release(release), /REFUSED/)
  await t.execution(rooms[0].release(release))
})

test('rules: a guest cannot change or remove a release', async (t) => {
  const { rooms } = await makeRooms(t, 'bob')
  const [alice, bob] = rooms
  await alice.release({ version: '1.0.0', source: 'src' })
  await waitFor(() => bob.latest)
  await t.exception(bob.release({ version: '1.0.0', source: 'other' }), /REFUSED/)
  await t.exception(cero.del(bob.room.releases, '1.0.0'), /REFUSED/)
})

test('rules: a guest cannot write a key under another member', async (t) => {
  const { rooms } = await makeRooms(t, 'bob')
  const [alice, bob] = rooms
  await t.exception(cero.put(bob.room.keys, { id: alice.me.id, key: 'kb' }), /REFUSED/)
  await t.execution(bob.addKey('kb'))
})

test('rules: a guest has a single key', async (t) => {
  const { rooms } = await makeRooms(t, 'bob')
  const [, bob] = rooms
  await bob.addKey('kb')
  await t.exception(cero.put(bob.room.keys, { id: `x/${bob.me.id}`, key: 'k2' }), /REFUSED/)
})

test('rules: a guest cannot write a signature under another member', async (t) => {
  const { rooms } = await makeRooms(t, 'bob')
  const [alice, bob] = rooms
  const row = { release: 'src', signature: 'sig' }
  await t.exception(cero.put(bob.room.signatures, { ...row, id: `src/${alice.me.id}` }), /REFUSED/)
  await t.execution(bob.sign({ source: 'src' }, 'sig'))
})
