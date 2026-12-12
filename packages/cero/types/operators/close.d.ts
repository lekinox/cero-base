/**
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {import('../calls/line.js').Line} Line
 */
export type Context = import('../lib/types.js').Context;
export type Line = import('../calls/line.js').Line;
/**
 * Stop using a context on this device; everything stays. Closing the root closes it all. On a line,
 * this device leaves the call: it goes on for the others, and ends with the last device on it.
 *
 * @param {Context | Line} ctx
 * @returns {Promise<void>}
 */
export declare function close(ctx: Context | Line): Promise<void>;
