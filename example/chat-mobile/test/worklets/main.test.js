import test from 'brittle'
import b4a from 'b4a'
import { cero } from 'chat-backend/client'
import { makeTestnet, streamPair } from '../../../chat-backend/test/helpers/index.js'
import start from '../../worklets/main.js'

test('mobile worker opens the phone store and keeps the same identity after a restart', async (t) => {
  t.timeout(10000)
  const { bootstrap } = await makeTestnet(t)
  const storage = await t.tmp()

  async function boot(setup) {
    const [ipc, client] = streamPair()
    // BareKit can deliver the storage path and the first RPC frame in the same turn.
    client.write(b4a.from(storage))
    const pending = cero.peek(client)
    await new Promise(setImmediate)
    const stop = await start({ ipc, bootstrap }, () => {})
    t.teardown(stop)
    t.is(await pending, setup)
    const me = await cero(client)
    const { data } = await cero.get(me.devices, me.device.id)
    t.is(data.isMobile, true, 'the device is a phone')
    return { me, stop }
  }

  const first = await boot(null)
  await cero.set(first.me.profile, { name: 'Alice' })
  await first.stop()

  const { me } = await boot(cero.SETUP.READY)
  t.is(me.id, first.me.id)
  t.is(me.device.id, first.me.device.id)
  t.is((await cero.get(me.profile)).data.name, 'Alice')
})
