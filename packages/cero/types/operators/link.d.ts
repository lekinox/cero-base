/**
 * @typedef {import('../lib/types.js').Context} Context
 */
export type Context = import('../lib/types.js').Context;
/**
 * Link this device to the identity behind a device invite, as a new device of it with no phrase on
 * it. It opens beside `me`; once accepted, `me` closes and its data is deleted. A denial or a failure
 * leaves `me` as it was.
 *
 * @param {Context} ctx  The root to replace.
 * @param {string} invite  A device invite, as `cero.invite(me)` gives it on a device of that identity.
 * @param {{ onpairing?: (id: string) => void }} [opts]  `onpairing`: the request's id as it is sent, the one the accepting device sees in `me.requests`.
 * @returns {Promise<Context>}  You, on this device.
 */
export declare function link(ctx: Context, invite: string, { onpairing }?: {
    onpairing?: (id: string) => void;
}): Promise<Context>;
