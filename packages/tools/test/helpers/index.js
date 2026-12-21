import createTestnet from '@hyperswarm/testnet'
import { cero } from '@cero-base/cero'
import { spec } from '../fixtures/spec/index.js'

export async function makeTestnet(t, size = 3) {
  const net = await createTestnet(size)
  t.teardown(() => net.destroy(), { order: 100 })
  return net
}

export async function openCero(t, opts = {}) {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, ...opts })
  t.teardown(() => me.close().catch(() => {}), { order: 5 })
  return me
}
