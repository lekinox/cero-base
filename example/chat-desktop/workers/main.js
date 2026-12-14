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
  // Keep recovery open until the user cancels.
  server = await serve(ipc, { storage, bootstrap, logs: 100, pairing: { timeout: 0 } })
} catch {
  Bare.exit(1)
}

goodbye(() => server.close())
