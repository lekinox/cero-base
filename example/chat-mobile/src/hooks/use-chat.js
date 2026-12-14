import { useEffect, useState } from 'react'
import { RTCPeerConnection, MediaStream } from 'react-native-webrtc'
import { cero } from 'chat-backend/client'
import { errorMessage } from 'chat-backend/errors'
import { getIPC } from '../lib/ipc'

// a store a quit left waiting for another device of the profile: the screen it waits on
const WAITING = { [cero.SETUP.RECOVERING]: 'restoring', [cero.SETUP.LINKING]: 'linking' }
const UNAVAILABLE = 'Could not open chat. Close any other instance and restart the app.'

export function useChat() {
  const [state, setState] = useState({ status: 'checking' })

  useEffect(() => {
    let gone = false
    const fail = (err) => {
      if (!gone) setState({ status: 'error', error: errorMessage(err, UNAVAILABLE) })
    }
    let ipc = null

    // a phrase is recovered from another device of the profile, however long until one is online
    const boot = async ({ name, phrase, invite } = {}, waiting = phrase && 'restoring') => {
      setState({ status: waiting || 'connecting' })
      let failed = false
      const live = () => !gone && !failed
      try {
        const me = await cero(ipc, {
          phrase,
          invite,
          onerror(err) {
            if (!live()) return
            if (err.level === cero.LOGS.CRITICAL) {
              failed = true
              fail(err)
            } else console.warn(errorMessage(err))
          },
          webrtc: { RTCPeerConnection, MediaStream },
          // the id the other device shows in its requests: the user compares them before approving
          onpairing: (request) => live() && setState({ status: 'linking', request })
        })
        if (live() && name && !phrase && !invite) await cero.set(me.profile, { name })
        if (live()) setState({ status: 'ready', me })
      } catch (err) {
        if (live()) fail(err)
      }
    }

    const run = async () => {
      ipc = await getIPC()
      if (gone) return ipc.terminate()
      ipc.once('close', () => fail())
      const held = await cero.peek(ipc)
      if (gone) return
      if (held) boot({}, WAITING[held])
      else setState({ status: 'setup', init: boot })
    }
    run().catch(fail)

    return () => {
      gone = true
      ipc?.terminate().catch(() => {})
    }
  }, [])

  return state
}
