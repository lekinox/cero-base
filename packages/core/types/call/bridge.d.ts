import EventEmitter from 'events';
/**
 * A signal as it crosses: `INVALID` for what is no offer or answer, or is over 64 KiB.
 *
 * @param {{ type: 'offer' | 'answer', sdp: string }} signal
 * @returns {{ type: number, sdp: string }}
 */
export declare function encode(signal: {
    type: 'offer' | 'answer';
    sdp: string;
}): {
    type: number;
    sdp: string;
};
/**
 * A local UDP port for one call over one open connection: what is sent to `port` from this host
 * reaches the bridge of the same `id` on the other end, which hands it to the local port that last
 * sent to it. Media goes as it is, may be dropped and never waits behind other media. Signals are
 * WebRTC descriptions, in order.
 */
export declare class Bridge extends EventEmitter {
    /** @type {import('@hyperswarm/secret-stream')} */
    stream: import('@hyperswarm/secret-stream');
    id: Uint8Array<ArrayBufferLike>;
    /** This side's alias, at the head of each datagram it sends. */
    alias: number;
    /** The other side's, -1 until the channel opens. */
    remote: number;
    opened: boolean;
    /** The other end routes this side's datagrams: media flows. */
    routed: boolean;
    closed: boolean;
    /** The local port media last came from; 0 before any. */
    sender: number;
    /** @type {import('udx-native/lib/socket.js')} */
    socket: import('udx-native/lib/socket.js');
    /** @type {number} The port to send media to. */
    port: number;
    /** @private */
    _key;
    /** @private */
    _link;
    /** @private */
    _prefix;
    /** @private */
    _out;
    /** @private */
    _in;
    /** @private */
    _signals;
    /** @private */
    _closing;
    /** @private */
    _channel;
    /** @private */
    _mux;
    /** @private */
    _onclose;
    /**
     * @param {import('@hyperswarm/secret-stream')} stream  An open connection.
     * @param {{ id: Uint8Array, udx: import('udx-native') }} opts  `id` names the call on both ends; `udx` makes the socket, the DHT's.
     */
    constructor(stream: import('@hyperswarm/secret-stream'), { id, udx }: {
        id: Uint8Array;
        udx: import('udx-native');
    });
    /**
     * Send a description to the other end, in order; kept until the channel opens.
     *
     * @param {{ type: 'offer' | 'answer', sdp: string }} signal
     * @returns {void}
     */
    signal(signal: {
        type: 'offer' | 'answer';
        sdp: string;
    }): void;
    /**
     * Tell the other end how loud this device speaks, while the channel is open; dropped before.
     *
     * @param {number} level
     * @returns {void}
     */
    level(level: number): void;
    /** @returns {Promise<void>} Resolves once the socket is closed. */
    close(): Promise<void>;
    /** @private */
    private _connect;
    /** @private */
    private _signal;
    /** @private */
    private _open;
    /** @private */
    private _routed;
    /** @private */
    private _outbound;
    /** @private */
    private _follow;
    /** @private */
    private _inbound;
    /** @private */
    private _forward;
}
