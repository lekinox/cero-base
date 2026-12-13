import { CeroError } from '@cero-base/core/errors'
import { isOptions } from '@cero-base/core/utils'

/**
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {import('../calls/line.js').Line} Line
 * @typedef {import('../lib/types.js').Ref} Ref
 * @typedef {{ name: string | null, id?: never, invite?: never } | { id: string, name?: never, invite?: never } | { invite: string, id?: never, name?: never }} OpenOpts
 */

export function selector(opts) {
  const keys = isOptions(opts) ? Object.keys(opts) : []
  if (keys.length === 1) {
    const [key] = keys
    const value = opts[key]
    if (key === 'name' && (value === null || typeof value === 'string')) return { name: value }
    if ((key === 'id' || key === 'invite') && typeof value === 'string' && value.trim()) {
      return { [key]: value }
    }
  }
  throw CeroError.INVALID('open: id, name or invite')
}

/**
 * Create with a name, reopen by id, or join by invite. A null name creates an unnamed space.
 *
 * @param {Ref} ref
 * @param {OpenOpts} opts
 * @returns {Promise<Context>}
 */
export async function open({ ctx, name: type }, opts) {
  return ctx.shared.enter(type, selector(opts))
}

/**
 * Stop using a context on this device; everything stays. Closing the root closes it all. On a line,
 * this device leaves the call: it goes on for the others, and ends with the last device on it.
 *
 * @param {Context | Line} ctx
 * @returns {Promise<void>}
 */
export async function close(ctx) {
  return ctx.close()
}

/**
 * Mark a handle as the one in use: it ranks first on the swarm, searching and announcing. Handles are
 * otherwise ranked by their last update. With `on` false it is in use no more.
 *
 * @param {Context} ctx
 * @param {boolean} [on]
 * @returns {Promise<void>}
 */
export async function activate(ctx, on = true) {
  return ctx.database.setActive(on)
}

/**
 * The app goes to the background: networking, storage and the Bluetooth radio pause together,
 * and every context reports `status.suspended`. On `me` only.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export async function suspend(ctx) {
  return ctx.device && ctx.suspend()
}

/**
 * The app is back in the foreground: everything `suspend` paused resumes. On `me` only.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export async function resume(ctx) {
  return ctx.device && ctx.resume()
}

/**
 * Turn the device's Bluetooth radio on or off, on `opts.topic` or else the default topic: the one
 * `cero()` opened with, or the channel's own. On, it links with the devices in range on the same
 * channel and topic, and everything syncs and joins over those links as over the internet.
 * Nothing is stored: the app sets it at every start.
 *
 * @param {Context} ctx
 * @param {boolean} [on]
 * @param {{ topic?: string }} [opts]
 * @returns {Promise<void>}
 */
export async function discover(ctx, on = true, opts) {
  return ctx.entry.me.device.nearby(on, opts)
}

/**
 * Rotate a handle's key now: a new epoch sealed to its members, so one removed before it reads
 * nothing written after. Needs the remove permission. A removal by an admin or the owner rotates
 * it as it resolves; this is for any other time.
 *
 * @param {Context} ctx
 * @returns {Promise<{ epoch: number }>}
 */
export async function rotate(ctx) {
  return ctx.database.rotate()
}

/**
 * Reveal the recovery phrase.
 *
 * @param {Context} ctx
 * @returns {Promise<string>}
 */
export async function reveal(ctx) {
  return ctx.identity.toPhrase()
}
