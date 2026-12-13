import { ROUTES } from './routed.js'
import { end, leave as hangup, mute, share } from './calls.js'

export const { get, watch, put, set, del, call, transact, supports, hook } = ROUTES
export const { open, close, suspend, resume, activate, discover } = ROUTES
export const { invite, accept, deny, revoke, cancel, leave, rotate, reveal, send, receive } = ROUTES

export const calls = { dial: ROUTES.dial, decline: ROUTES.decline, end, leave: hangup, mute, share }
