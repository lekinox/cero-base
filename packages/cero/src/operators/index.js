import { CLIENT } from '../lib/constants.js'
import * as worker from './worker.js'

/**
 * The verbs as an app calls them: one called on a UI's context goes to the worker, any other runs here.
 *
 * @template T
 * @param {T} operators
 * @returns {T}
 */
function crossing(operators) {
  const cross = ([name, operator]) => {
    const either = (target, ...args) => {
      const client = (target?.ctx ?? target)?.[CLIENT]
      return client ? client.ask(name, target, ...args) : operator(target, ...args)
    }
    return [name, either]
  }
  return Object.fromEntries(Object.entries(operators).map(cross))
}

const { end, share, unshare, mute, ...asked } = worker

export const {
  get,
  watch,
  put,
  set,
  del,
  call,
  dial,
  tx,
  supports,
  before,
  after,
  open,
  close,
  suspend,
  resume,
  activate,
  nearby,
  invite,
  accept,
  deny,
  revoke,
  cancel,
  leave,
  rotate,
  phrase,
  receive,
  send,
  inbox,
  link,
  restore
} = crossing(asked)
export { end, share, unshare, mute }
