import createTestnet from '@hyperswarm/testnet'
import { Duplex } from 'streamx'

export function streamPair() {
  const a = new Duplex({ write: (data, done) => done(null, b.push(data)) })
  const b = new Duplex({ write: (data, done) => done(null, a.push(data)) })
  return [a, b]
}

export async function makeTestnet(t) {
  const net = await createTestnet(3)
  t.teardown(() => net.destroy(), { order: 100 })
  return net
}
