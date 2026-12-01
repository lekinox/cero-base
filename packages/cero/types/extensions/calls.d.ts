import { Ref } from '../lib/refs.js';
/**
 * How often a device on a call beats, how long one stays silent before it is a ghost, how long a
 * call rings once a device sees it, and how old a ring may be when a device first sees it. A test
 * shortens them.
 */
export declare const durations: {
    beat: number;
    ghost: number;
    ring: number;
    fresh: number;
};
/**
 * Calls in the app's handles: who is on one, ringing the members it names, the media between them,
 * and the verbs `dial`, `end`, `mute`, `unmute`, `share`, `unshare`, and `deny` on a ring. Every handle type has them, or the `types` named.
 * The rows change only through the actions it declares, under rules every device runs at apply.
 *
 * @param {{ types?: string[] }} [opts]
 * @returns {import('./index.js').Extension}
 */
export declare function calls({ types }?: {
    types?: string[];
}): import('./index.js').Extension;
/**
 * This device's calls: one line per room, and the rings of the rooms open here.
 */
export declare class Calls {
    me: import("../handle/index.js").Context;
    types: Set<string>;
    now: () => number;
    /** @type {Map<string, Promise<Line>>} */
    lines: Map<string, Promise<Line>>;
    /** @private */
    _closed;
    /** @private */
    _timer;
    /** @private */
    _rings;
    /** @private @type {Map<string, { key: string, until: number }>} */
    _seen;
    /** @private @type {Map<string, Promise<void>>} */
    _hangups;
    /** @private @type {Map<string, import('../handle/index.js').Context>} */
    _kept;
    /** @private */
    _onhandle;
    /**
     * @param {import('../handle/index.js').Context} me
     * @param {string[]} types  The handle types with calls.
     */
    constructor(me: import('../handle/index.js').Context, types: string[]);
    /** @private */
    private _resume;
    /** @private */
    private _mark;
    /** @private */
    private _unlist;
    /**
     * @param {import('../handle/index.js').Context} room
     * @param {{ to?: string[] | null, stream?: MediaStream | null }} [opts]
     * @returns {Promise<Line>}
     */
    dial(room: import('../handle/index.js').Context, { to, stream, off }?: {
        to?: string[] | null;
        stream?: MediaStream | null;
    }): Promise<Line>;
    /** @param {import('../handle/index.js').Context} room @param {string} reason */
    deny(room: import('../handle/index.js').Context, reason: string): Promise<void>;
    /** @param {import('../handle/index.js').Context} ctx */
    hangup(ctx: import('../handle/index.js').Context): Promise<void>;
    close(): void;
    /** @private */
    private _gone;
    /** @private */
    private _open;
    /** @private */
    private _follow;
    /** @private */
    private _queue;
    /** @private */
    private _ring;
    /** @private */
    private _expire;
}
/**
 * This device on a room's call. Its state is the room's rows; it closes when its own row goes. It
 * holds a connection to each other device on the call, and with WebRTC here, the media over them.
 */
export declare class Line {
    id: string;
    audio: Ref;
    video: Ref;
    screen: Ref;
    spec: import("../lib/line.js").Wire;
    peers: Ref;
    closed: boolean;
    /** @private */
    _calls;
    /** @private */
    _room;
    /** @private */
    _device;
    /** @private */
    _stream;
    /** @private */
    _ac;
    /** @private */
    _owned;
    /** @private */
    _fns;
    /** @private */
    _feeds;
    /** @private */
    _lanes;
    /** @private */
    _ports;
    /** @private */
    _live;
    /** @private */
    _key;
    /** @private @type {Map<string, string>} */
    _keys;
    /** @private @type {Set<string>} */
    _met;
    /** @private @type {Map<string, { port: number, sent: { seq: number } & import('../lib/media.js').Signal }>} */
    _signals;
    /** @private */
    _seq;
    /** @private @type {Map<string, number>} */
    _levels;
    /** @private @type {ReturnType<typeof setTimeout> | null} */
    _soon;
    /** @private */
    _late;
    /** @private @type {import('../lib/media.js').Bridge['self']} */
    _mine;
    /** @private */
    _call;
    /** @private */
    _media;
    /** @private */
    _sleeping;
    /** @private @type {Promise<void> | null} */
    _closing;
    /** @private */
    _updating;
    /** @private */
    _beat;
    /** @private */
    _beating;
    /** @private */
    _ghost;
    /** @private */
    _offs;
    /**
     * @param {Calls} calls
     * @param {import('../handle/index.js').Context} room
     * @param {string} device  This device's id in the room, its `participants` row.
     * @param {MediaStream | null} stream
     * @param {{ publicKey: Uint8Array, secretKey: Uint8Array }} keyPair  This device's key pair on the room's calls.
     */
    constructor(calls: Calls, room: import('../handle/index.js').Context, device: string, stream: MediaStream | null, keyPair: {
        publicKey: Uint8Array;
        secretKey: Uint8Array;
    });
    /** @returns {AbortSignal} fires when the line closes */
    get signal(): AbortSignal;
    /**
     * Tie a watch to the line: it ends when the line closes.
     *
     * @template {import('streamx').Readable} T
     * @param {T} stream
     * @returns {T}
     */
    own<T extends import('streamx').Readable>(stream: T): T;
    /** Leave the call: it goes on for the others, and ends with the last device on it. */
    close(): Promise<void>;
    /** @private */
    private _finish;
    /** @private */
    private _add;
    /** @private */
    private _lane;
    /** @private */
    private _share;
    /** @private */
    private _signal;
    /** @private */
    private _say;
    /** @private */
    private _voice;
    /** @private */
    private _sound;
    /** @private */
    private _at;
    /** @private */
    private _drop;
    /** @private */
    private _shut;
    /** @private */
    private _rows;
    /** @private */
    private _peers;
    /** @private */
    private _own;
    /** @private */
    private _entry;
    /** @private */
    private _onPeers;
    /** @private */
    private _onFeed;
    /** @private */
    private _changed;
    /** @private */
    private _feed;
    /** @private */
    private _tell;
    /** @private */
    private _moved;
    /** @private */
    private _heard;
    /** @private */
    private _update;
    /** @private */
    private _schedule;
    /** @private */
    private _pulse;
    /** @private */
    private _report;
}
