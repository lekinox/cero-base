import process from 'process'
import HyperDHT from 'hyperdht'
import b4a from 'b4a'

import { Call } from '../../src/call/index.js'

// two calls with media flowing and a retry waiting, closed in their own process, so a test can time how long it lives on
const bootstrap = JSON.parse(process.argv.at(-1))
const a = new HyperDHT({ bootstrap })
const b = new HyperDHT({ bootstrap })
const ka = HyperDHT.keyPair()
const kb = HyperDHT.keyPair()
const nobody = HyperDHT.keyPair().publicKey
const x = new Call({ dht: a, keyPair: ka, id: 'call' })
const y = new Call({ dht: b, keyPair: kb, id: 'call' })
await Promise.all([x.ready(), y.ready()])
x.set([kb.publicKey, nobody])
y.set([ka.publicKey])
const port = await new Promise((resolve) => x.on('peer', (key, port) => resolve(port)))
const media = a.udx.createSocket()
media.bind(0, '127.0.0.1')
media.trySend(b4a.from('media'), port, '127.0.0.1')
const waiting = x._peers._peers.get(b4a.toString(nobody, 'hex'))
while (waiting.timer === null) await new Promise((resolve) => setTimeout(resolve, 20))

await Promise.all([x.close(), y.close()])
await media.close()
await Promise.all([a.destroy(), b.destroy()])
console.log('closed')
