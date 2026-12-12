export type Context = import('../lib/types.js').Context;
export type Line = import('../calls/line.js').Line;
export type Ref = import('../lib/types.js').Ref;
/**
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {import('../calls/line.js').Line} Line
 * @typedef {import('../lib/types.js').Ref} Ref
 */
/**
 * Start a call in a room, ringing the members `to` names, every other member without it, or join
 * the call going there. The same room gives the same line until it closes. Needs the `calls()`
 * extension in the build: without it `INVALID`. `stream`, the camera and microphone, goes to every
 * device on the call where WebRTC runs, the UI.
 *
 * @param {Context} ctx
 * @param {{ to?: string[], stream?: MediaStream }} [opts]
 * @returns {Promise<Line>}
 */
declare function dial(ctx: Context, opts?: {
    to?: string[];
    stream?: MediaStream;
}): Promise<Line>;
/**
 * End a call for everyone on it: every line of it closes.
 *
 * @param {Line} line
 * @returns {Promise<void>}
 */
declare function end(line: Line): Promise<void>;
/**
 * Send a stream on a line where WebRTC runs: on `line` the camera and microphone, in place of the
 * ones before; on `line.screen` a screen, beside them. In a worker with no UI it does nothing.
 *
 * @param {Line | Ref} given  A line, or its `screen`.
 * @param {MediaStream} stream
 * @returns {Promise<void>}
 */
declare function share(given: Line | Ref, stream: MediaStream): Promise<void>;
/**
 * Stop the stream `share` or `dial` sent on `line`, or the screen on `line.screen`. The app's tracks
 * stay as they are.
 *
 * @param {Line | Ref} given
 * @returns {Promise<void>}
 */
declare function unshare(given: Line | Ref): Promise<void>;
/**
 * Pause a lane of a line, `line.audio` or `line.video`, or with `flag` false let it go on: every device on
 * the call sees it.
 *
 * @param {Ref} lane
 * @param {boolean} [flag]
 * @returns {Promise<void>}
 */
declare function mute(lane: Ref, flag?: boolean): Promise<void>;
declare const bridge: {
    lane(line: any, name: any, on: any): Promise<void>;
    signal(line: any, id: any, port: any, data: any): any;
    level(line: any, loud: any): any;
};
export { dial, end, share, unshare, mute, bridge };
