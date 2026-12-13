import { ROUTES } from './routed.js'

export const { get, watch, put, set, del, call, tx, supports, before, after } = ROUTES
export const { open, close, suspend, resume, activate, nearby } = ROUTES
export const { invite, accept, deny, revoke, cancel, leave, rotate, phrase, receive } = ROUTES
export const { isRemoved } = ROUTES
export const { send, inbox, dial } = ROUTES
export { end, share, unshare, mute } from './calls.js'
