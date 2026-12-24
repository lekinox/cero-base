import { ROUTES } from './routed.js'
import { end, leave as hangup, mute, share } from './calls.js'

export const { get, watch, put, set, del, call, download, tx, supports, hook } = ROUTES
export const { open, close, suspend, resume, activate, discover } = ROUTES
export const { invite, accept, decline, revoke, cancel, leave, rotate, reveal, send, receive } =
  ROUTES

export const calls = {
  dial: ROUTES.dial,
  decline: ROUTES.declineCall,
  end,
  leave: hangup,
  mute,
  share
}
export { STATUS, LOGS, SETUP } from '../lib/constants.js'
