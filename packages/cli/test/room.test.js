import test from 'brittle'

import { makeRoom, makeRooms, waitFor } from './helpers/index.js'

test('join: both sides see the keys with their names', async (t) => {
  const { rooms } = await makeRooms(t, 'bob')
  const [alice, bob] = rooms
  await alice.addKey('ka')
  await bob.addKey('kb')
  for (const room of rooms) {
    await waitFor(() => room.keys.length === 2 && room.keys.every(({ name }) => name !== 'Someone'))
    const keys = room.keys.map(({ name, key }) => [name, key]).sort()
    t.alike(keys, [
      ['alice', 'ka'],
      ['bob', 'kb']
    ])
  }
})

test('sign: a signature made while the owner is closed arrives when they reopen', async (t) => {
  const { testnet, rooms } = await makeRooms(t, 'bob')
  const [alice, bob] = rooms
  const release = { version: '1.0.0', source: 'src' }
  await alice.release(release)
  await waitFor(() => bob.latest)
  const { id } = alice.room
  await alice.close()
  await bob.sign(release, 'sig')
  const again = await makeRoom(t, testnet, 'alice', alice.dir)
  await again.enter({ id })
  const [row] = await waitFor(() => again.signatures(release).length && again.signatures(release))
  t.is(row.signature, 'sig')
  t.is(row.id, `src/${bob.me.id}`)
})

test('name: is kept, and a change reaches the others', async (t) => {
  const { testnet, rooms } = await makeRooms(t, 'bob')
  const [alice, bob] = rooms
  await bob.addKey('kb')
  await waitFor(() => alice.keys[0]?.name === 'bob')
  const { id } = bob.room
  await bob.close()
  const renamed = await makeRoom(t, testnet, null, bob.dir)
  t.is(renamed.name, 'bob')
  await renamed.setName(' Luis\x1b ')
  await renamed.close()
  const again = await makeRoom(t, testnet, null, bob.dir)
  await again.enter({ id })
  await waitFor(() => alice.keys[0].name === 'Luis')
  t.is(again.name, 'Luis')
})

test('name: a new computer has none yet', async (t) => {
  const { testnet } = await makeRooms(t)
  t.is((await makeRoom(t, testnet)).name, null)
})
