import process from 'process'
import Client from 'hypertracker/client'
import HyperDHT from 'hyperdht'
import crypto from 'hypercore-crypto'
import hid from 'hypercore-id-encoding'
import { cero, put, open, close, invite, watch } from '../../../src/index.js'
import { bundled, pulse } from '../../../src/extensions/index.js'
import { spec } from './spec/pulse/index.js'

// a device that writes and closes, fails to open, closes as it waits for a write it heard of, or
// writes with no service and waits to be killed, in its own process
const [dir, bootstrap, key, mode, id] = process.argv.slice(-5)
const extensions = [...bundled, pulse(key)]
const opts = { bootstrap: JSON.parse(bootstrap), extensions, maxIdleOpen: 0 }

function until(stream, fn) {
  return new Promise((resolve) =>
    stream.on('data', ({ data }) => {
      if (!fn(data)) return
      stream.destroy()
      resolve()
    })
  )
}

async function main() {
  if (mode === 'throw') {
    extensions.push({
      setup() {
        throw new Error('a setup that fails')
      }
    })
    await cero(dir, spec, opts).catch(() => {})
  } else if (mode === 'wake') {
    const a = await cero(`${dir}/a`, spec, opts)
    const b = await cero(`${dir}/b`, spec, opts)
    const ctx = await open(a.team, { name: 'clinic' })
    const joined = await open(b.team, { invite: await invite(ctx) })
    // b holds all a wrote before it closes the room
    await put(ctx.messages, { text: 'hello' })
    await until(watch(joined.messages), (rows) => rows.length)
    await close(joined)
    const { encryptionKey } = ctx.database
    await a.close()
    // a member's bump, and no device to catch up with: b waits as it closes
    const opening = b.shared._opening.bind(b.shared)
    const opened = new Promise((resolve) => {
      b.shared._opening = (...args) => (resolve(), opening(...args))
    })
    const dht = new HyperDHT({ bootstrap: JSON.parse(bootstrap) })
    const member = new Client(hid.decode(key), { dht })
    const [ns] = crypto.namespace('cero/bump', 1)
    member.announce(crypto.keyPair(crypto.hash([ns, encryptionKey])), { bump: Date.now() + 1000 })
    await opened
    await member.close()
    await dht.destroy()
    await b.close()
  } else if (mode === 'owe') {
    const me = await cero(dir, spec, { ...opts, extensions: [pulse(key)] })
    const ctx = await open(me.team, { id })
    await put(ctx.messages, { text: 'offline' })
    await until(watch(me.local.pulses), (rows) => rows.find((row) => row.id === id)?.owed)
    console.log('owed')
  } else {
    const me = await cero(dir, spec, opts)
    const ctx = await open(me.team, { name: 'clinic' })
    await put(ctx.messages, { text: 'hi' })
    await put(ctx.messages, { text: 'again' })
    await me.close()
  }
  if (mode !== 'owe') console.log('closed')
}

main()
