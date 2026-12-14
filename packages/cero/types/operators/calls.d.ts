export type Context = import('../lib/types.js').Context;
export type Line = import('../calls/line.js').Line & Record<'audio' | 'video' | 'screen' | 'peers' | 'call', Ref>;
export type Ref = import('../lib/types.js').Ref;
/**
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {import('../calls/line.js').Line & Record<'audio' | 'video' | 'screen' | 'peers' | 'call', Ref>} Line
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
declare const end: (line: Line) => Promise<void>;
/**
 * Send a stream on a line where WebRTC runs: on `line` the camera and microphone, in place of the
 * ones before; on `line.screen` a screen, beside them. In a worker with no UI it does nothing.
 *
 * @param {Line | Ref} given  A line, or its `screen`.
 * @param {MediaStream | null} stream  Pass null to stop sharing.
 * @returns {Promise<void>}
 */
declare function share(given: Line | Ref, stream: MediaStream | null): Promise<void>;
/**
 * Leave the call on this device. Other participants can keep talking.
 * @param {Line} line
 * @returns {Promise<void>}
 */
declare const leave: (line: Line) => Promise<void>;
/**
 * Decline an incoming call using its row in me.local.rings.
 * @param {Context} ctx
 * @param {{ id: string, rungAt: number }} ring
 * @param {{ reason?: string }} [opts]
 * @returns {Promise<void>}
 */
declare function decline(ctx: Context, ring: {
    id: string;
    rungAt: number;
}, opts?: {
    reason?: string;
}): Promise<void>;
/**
 * Pause a lane of a line, `line.audio` or `line.video`, or with `flag` false let it go on: every device on
 * the call sees it.
 *
 * @param {Ref} lane
 * @param {boolean} [flag]
 * @returns {Promise<void>}
 */
declare function mute(lane: Ref, flag?: boolean): Promise<void>;
declare const BRIDGE: {
    end: typeof end;
    lane: (line: any, name: any, on: any) => Promise<void>;
    signal: (line: any, id: any, port: any, data: any) => any;
    level: (line: any, loud: any) => any;
};
export { dial, end, share, mute, leave, decline, BRIDGE };
