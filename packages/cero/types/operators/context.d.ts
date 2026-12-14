export type Context = import('../lib/types.js').Context;
export type Line = import('../calls/line.js').Line;
export type Ref = import('../lib/types.js').Ref;
export type OpenOpts = {
    name: string | null;
    id?: never;
    invite?: never;
} | {
    id: string;
    name?: never;
    invite?: never;
} | {
    invite: string;
    id?: never;
    name?: never;
};
/**
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {import('../calls/line.js').Line} Line
 * @typedef {import('../lib/types.js').Ref} Ref
 * @typedef {{ name: string | null, id?: never, invite?: never } | { id: string, name?: never, invite?: never } | { invite: string, id?: never, name?: never }} OpenOpts
 */
export declare function selector(opts: any): {
    name: any;
} | {
    [x: string]: string;
    name?: undefined;
};
/**
 * Create with a name, reopen by id, or join by invite. A null name creates an unnamed space.
 *
 * @param {Ref} ref
 * @param {OpenOpts} opts
 * @returns {Promise<Context>}
 */
export declare const open: ({ ctx, name: type }: Ref, opts: OpenOpts) => Promise<Context>;
/**
 * Stop using a context on this device; everything stays. Closing the root closes it all. On a line,
 * this device leaves the call: it goes on for the others, and ends with the last device on it.
 *
 * @param {Context | Line} ctx
 * @returns {Promise<void>}
 */
export declare const close: (ctx: Context | Line) => Promise<void>;
/**
 * Mark a handle as the one in use: it ranks first on the swarm, searching and announcing. Handles are
 * otherwise ranked by their last update. With `on` false it is in use no more.
 *
 * @param {Context} ctx
 * @param {boolean} [on]
 * @returns {Promise<void>}
 */
export declare const activate: (ctx: Context, on?: boolean) => Promise<void>;
/**
 * The app goes to the background: networking, storage and the Bluetooth radio pause together,
 * and every context reports `status.suspended`. On `me` only.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export declare const suspend: (ctx: Context) => Promise<void>;
/**
 * The app is back in the foreground: everything `suspend` paused resumes. On `me` only.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export declare const resume: (ctx: Context) => Promise<void>;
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
export declare const discover: (ctx: Context, on?: boolean, opts?: {
    topic?: string;
}) => Promise<void>;
/**
 * Rotate a handle's key now: a new epoch sealed to its members, so one removed before it reads
 * nothing written after. Needs the remove permission. A removal by an admin or the owner rotates
 * it as it resolves; this is for any other time.
 *
 * @param {Context} ctx
 * @returns {Promise<{ epoch: number }>}
 */
export declare const rotate: (ctx: Context) => Promise<{
    epoch: number;
}>;
/**
 * Reveal the recovery phrase.
 *
 * @param {Context} ctx
 * @returns {Promise<string>}
 */
export declare const reveal: (ctx: Context) => Promise<string>;
