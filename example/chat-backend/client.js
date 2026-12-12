import { cero } from '@cero-base/cero/client'
import { spec } from './spec/index.js'

export const restore = cero.restore
export const link = cero.link

// webrtc: the WebRTC a call's media runs on, `react-native-webrtc` on a phone; a window has its own
export async function connect(ipc, { name, phrase, invite, onpairing, webrtc } = {}) {
  const me = await cero(ipc, spec, { phrase, invite, onpairing, webrtc })
  if (name) await cero.set(me.profile, { name })
  return me
}
