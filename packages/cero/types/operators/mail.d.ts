export type Context = import('../lib/types.js').Context;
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
declare const send: (ctx: Context, to: string, value: unknown, opts?: {
    keep?: boolean;
}) => Promise<void>;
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
declare function receive(ctx: Context, secret: Uint8Array, fn: (data: unknown, mail: {
    id: string;
    from: string;
    device: string;
}) => unknown, { signal, ...opts }?: {
    keep?: boolean;
    signal?: AbortSignal;
}): () => Promise<void>;
export { send, receive };
