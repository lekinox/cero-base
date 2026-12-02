/* global Bare */
import fs from 'fs'
import { isInitialized } from 'chat-backend'
import { serve } from 'chat-backend/server'

// The worker the app starts. The app cannot read the store itself: its first message names the
// folder the store is in and is answered with what the store holds, before the RPC takes the stream.
export default async function start({ ipc }, ready) {
  ready()
  const storage = String(await new Promise((resolve) => ipc.once('data', resolve)))
  ipc.pause()

  const log = (label, err) => {
    const msg = `[${label}] ${err.stack || err.message || err}\n`
    console.error(msg)
    try {
      fs.appendFileSync(storage + '/error.log', new Date().toISOString() + ' ' + msg)
    } catch {}
  }
  Bare.on('unhandledRejection', (err) => log('unhandledRejection', err))
  Bare.on('uncaughtException', (err) => log('uncaughtException', err))

  ipc.write(Buffer.from(JSON.stringify(await isInitialized(storage))))
  await serve(ipc, { storage })
}
