/* global Bare */
import goodbye from 'graceful-goodbye'
import { serve } from 'chat-backend/server'

const storage = Bare.argv[2]
// host:port,host:port: a local test network instead of the public one
const bootstrap = Bare.argv[3]?.split(',').map((node) => {
  const [host, port] = node.split(':')
  return { host, port: Number(port) }
})
const ipc = Bare.IPC

for (const event of ['uncaughtException', 'unhandledRejection']) {
  Bare.on(event, () => Bare.exit(1))
}

let server
try {
  // a phrase waits for a device of the profile as long as it takes: the user cancels, not a timer
  server = await serve(ipc, {
    storage,
    logs: 100,
    pairingTimeout: 0,
    ...(bootstrap && { bootstrap })
  })
} catch {
  Bare.exit(1)
}

goodbye(() => server.close())
