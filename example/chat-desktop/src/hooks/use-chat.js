import { useEffect, useState } from 'react'
import { cero } from 'chat-backend/client'
import { errorMessage } from 'chat-backend/errors'
import { getIPC } from '../lib/ipc'

const WORKER = '/workers/main.js'
// a store a quit left waiting for another device of the profile: the screen it waits on
const WAITING = { [cero.SETUP.RECOVERING]: 'restoring', [cero.SETUP.LINKING]: 'linking' }
const UNAVAILABLE = 'Could not open chat. Close any other instance and restart the app.'

export function useChat() {
  const [state, setState] = useState({ status: 'checking' })

  useEffect(() => {
    let ipc = null
    let gone = false
    const fail = (err) => {
      if (!gone) setState({ status: 'error', error: errorMessage(err, UNAVAILABLE) })
    }

    const start = () => {
      const run = getIPC(WORKER)
      run.once('close', () => {
        if (ipc === run) fail()
      })
      return run
    }

    const cleanup = () => {
      gone = true
      ipc?.destroy()
    }

    const cancel = async () => {
      const run = ipc
      ipc = null
      run?.destroy()
      await window.bridge.stopWorker(WORKER)
      if (!gone) setState({ status: 'setup', init: boot })
    }

    // a phrase is recovered from another device of the profile, however long until one is online
    const boot = async ({ name, phrase, invite } = {}, waiting = phrase && 'restoring') => {
      setState(waiting ? { status: waiting, cancel } : { status: 'connecting' })
      const run = (ipc ??= start())
      let failed = false
      const live = () => !gone && !failed && ipc === run
      try {
        const me = await cero(run, {
          phrase,
          invite,
          onerror(err) {
            if (!live()) return
            if (err.level === cero.LOGS.CRITICAL) {
              failed = true
              fail(err)
            } else console.warn(errorMessage(err))
          },
          // the id the other device shows in its requests: the user compares them before approving
          onpairing: (request) => live() && setState({ status: 'linking', request })
        })
        if (live() && name && !phrase && !invite) await cero.set(me.profile, { name })
        if (live()) setState({ status: 'ready', me })
      } catch (err) {
        if (live()) fail(err)
      }
    }

    ipc = start()
    cero
      .peek(ipc)
      .then((state) => {
        if (gone) return
        if (state) boot({}, WAITING[state])
        else setState({ status: 'setup', init: boot })
      })
      .catch(fail)

    return cleanup
  }, [])

  return state
}
