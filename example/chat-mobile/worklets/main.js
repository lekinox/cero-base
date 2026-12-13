/* global Bare */
import fs from 'fs'
import { LOGS } from '@cero-base/cero'
import { serve } from 'chat-backend/server'

export default async function start({ ipc }, ready) {
  ready()
  const storage = String(await new Promise((resolve) => ipc.once('data', resolve)))
  ipc.pause()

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
  const server = await serve(ipc, { storage, logs: 100, onlog })
  return () => server.close()
}
