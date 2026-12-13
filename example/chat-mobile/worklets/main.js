/* global Bare */
import fs from 'fs'
import { LOGS } from '@cero-base/cero'
import { serve } from 'chat-backend/server'

export default async function start({ ipc, bootstrap }, ready) {
  // Read only the path. The first RPC frame can already be queued behind it.
  await new Promise((resolve) => {
    ipc.once('readable', resolve)
    ready()
  })
  const storage = String(ipc.read())

  const onlog = (entry) => {
    if (entry.level !== LOGS.ERROR && entry.level !== LOGS.CRITICAL) return
    const line = JSON.stringify(entry)
    console.error(line)
    try {
      fs.appendFileSync(storage + '/error.log', line + '\n')
    } catch {}
  }
  for (const event of ['unhandledRejection', 'uncaughtException']) {
    Bare.on(event, () => {
      onlog({ createdAt: Date.now(), level: LOGS.CRITICAL, event })
      Bare.exit(1)
    })
  }
  const server = await serve(ipc, { storage, bootstrap, isMobile: true, logs: 100, onlog })
  return () => server.close()
}
