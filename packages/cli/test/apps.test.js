import test from 'brittle'

import { Apps } from '../src/apps.js'
import { Seeds } from '../src/seeds.js'
import { makeRoom, makeTestnet, waitFor } from './helpers/index.js'

test('follow: a project that shows up later opens by itself', async (t) => {
  const testnet = await makeTestnet(t)
  const owner = await makeRoom(t, testnet, 'alice')
  await owner.create('Chat')
  const home = await makeRoom(t, testnet, 'bob')
  const seeds = new Seeds(() => ({ done: new Promise(() => {}), stop: () => {} }))
  const apps = new Apps({ dir: home.dir, home, keys: { key: null }, seeds })
  t.teardown(() => apps.close(), { order: 1 })
  let drawn = 0
  apps.onchange = (session) => session || drawn++
  apps.follow()
  const session = await apps.add({ invite: await owner.invite() })
  await waitFor(() => drawn > 0 && apps.sessions.size === 1)
  t.is(apps.list.length, 1)
  t.is(await apps.open(session.room.room.id), session, 'opened once')
})
