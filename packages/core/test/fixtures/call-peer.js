import process from 'process'
import HyperDHT from 'hyperdht'
import b4a from 'b4a'

import { Peers } from '../../src/call/peers.js'
import { Call } from '../../src/call/index.js'

// a device in its own process that holds one key, so a test can freeze it with SIGSTOP or kill it:
// `peers`, `deaf` (it never dials, it only answers) or `call` (a Call on the id 'call')
const [bootstrap, seed, key, mode] = process.argv.slice(-4)
const dht = new HyperDHT({ bootstrap: JSON.parse(bootstrap) })
const keyPair = HyperDHT.keyPair(b4a.from(seed, 'hex'))
if (mode === 'deaf') {
  const connect = dht.connect.bind(dht)
  dht.connect = (remote, opts = {}) => {
    const stream = connect(remote, opts)
    if (opts.keyPair) queueMicrotask(() => stream.destroy())
    return stream
  }
}
if (mode === 'call') {
  const call = new Call({ dht, keyPair, id: 'call' })
  await call.ready()
  console.log('ready')
  call.on('peer', () => console.log('connected'))
  call.set([key])
} else {
  const peers = new Peers({ dht, keyPair })
  await peers.ready()
  console.log('ready')
  peers.on('connection', () => console.log('connected'))
  peers.add(key)
}
