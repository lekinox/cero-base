import { onAbort } from '@cero-base/core/utils'
import { CeroError } from '@cero-base/core/errors'

/**
 * @typedef {import('../lib/types.js').Context} Context
 */

/**
 * Send a value to an address, signed by this identity. Resolves once the outbox keeps it; it is
 * delivered in the background, from a mirror too when the owner is offline. `keep: false` erases
 * this device's copy once a device or a mirror stored it.
 *
 * @param {Context} ctx
 * @param {string} to  As `cero.derive(secret)` gives it.
 * @param {unknown} value
 * @param {{ keep?: boolean }} [opts]
 * @returns {Promise<void>}
 */
function send(ctx, to, value, opts) {
  return ctx.entry.me.device.mail.send(ctx.identity, to, value, opts)
}

/**
 * Receive what is sent to the address `secret` owns, with its id and who sent it. A message stays
 * until `fn` resolves, and one it did not finish comes again on the next start, under the same id;
 * anything unsigned or signed for another address is dropped. `keep: false` erases each message
 * from this device once handled. Where cero runs only, not over RPC.
 *
 * @param {Context} ctx
 * @param {Uint8Array} secret
 * @param {(data: unknown, mail: { id: string, from: string, device: string }) => unknown} fn
 * @param {{ keep?: boolean, signal?: AbortSignal }} [opts]
 * @returns {() => Promise<void>}  Stops receiving.
 */
function receive(ctx, secret, fn, { signal, ...opts } = {}) {
  if (typeof fn !== 'function') throw CeroError.INVALID('receive takes a mail handler')
  if (signal?.aborted) return async () => {}
  const close = ctx.entry.me.device.mail.inbox(secret, fn, opts)
  if (!signal) return close
  let closing
  const stop = () => {
    off()
    return (closing ??= Promise.resolve(close()))
  }
  const off = onAbort(signal, () => stop().catch(ctx.onerror))
  return stop
}

export { send, receive }
