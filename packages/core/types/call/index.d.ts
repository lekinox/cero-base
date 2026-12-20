import EventEmitter from 'events';
import ReadyResource from 'ready-resource';
import { Peers } from './peers.js';
export { Peers };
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
    _routed: boolean;
    closed: boolean;
    /** The local port media last came from; 0 before any. */
    sender: number;
    /** @type {import('udx-native/lib/socket.js')} */
    socket: import('udx-native/lib/socket.js');
    /** @type {number} The port to send media to. */
    port: number;
    /** @private */
    private _key;
    /** @private */
    private _link;
    /** @private */
    private _out;
    /** @private */
    private _in;
    /** @private */
    private _signals;
    /** @private */
    private _closing;
    /** @private */
    private _channel;
    /** @private */
    private _mux;
    /** @private */
    private _onclose;
    /**
     * @param {{ stream: import('@hyperswarm/secret-stream'), id: Uint8Array, udx: import('udx-native') }} opts  `stream` is an open connection; `id` names the call on both ends; `udx` makes the socket, the DHT's.
     */
    constructor({ stream, id, udx }: {
        stream: import('@hyperswarm/secret-stream');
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
    private _inbound;
    /** @private */
    private _forward;
}
export type CallOpts = {
    /**
     * The DHT to connect on, the network's.
     */
    dht: import('hyperdht');
    /**
     * This device's call key pair: the key the others hold.
     */
    keyPair: {
        publicKey: Uint8Array;
        secretKey: Uint8Array;
    };
    /**
     * Names the call on every device in it.
     */
    id: string | Uint8Array;
    /**
     * Blind relay keys, the network's.
     */
    relayThrough?: Array<string | Uint8Array> | null;
};
/**
 * @typedef {object} CallOpts
 * @property {import('hyperdht')} dht  The DHT to connect on, the network's.
 * @property {{ publicKey: Uint8Array, secretKey: Uint8Array }} keyPair  This device's call key pair: the key the others hold.
 * @property {string | Uint8Array} id  Names the call on every device in it.
 * @property {Array<string | Uint8Array> | null} [relayThrough]  Blind relay keys, the network's.
 */
/**
 * The media transport of one call: a connection to each device in it and, over each, a local port
 * for the app's WebRTC to send to. Events: `'peer'(key, port)` when a device's port opens or
 * changes, also for the ones already open when a listener is added; `'peer-close'(key)` once no
 * connection to it is open or opening; `'signal'(key, { type, sdp })`; `'level'(key, level)`.
 */
export declare class Call extends ReadyResource {
    /** @private */
    private _peers;
    /** @type {import('hyperdht')} */
    dht: import('hyperdht');
    id: Uint8Array<ArrayBufferLike>;
    /** @type {Map<string, number>} The local port of each device, by key in hex, from its `'peer'` to its `'peer-close'`. */
    peers: Map<string, number>;
    /** @private @type {Map<Bridge, string>} Oldest first. */
    private _bridges;
    /** @private */
    private _level;
    /** @param {CallOpts} opts */
    constructor({ dht, keyPair, id, relayThrough }?: CallOpts);
    /** @returns {Map<string, import('@hyperswarm/secret-stream')>} The open connection to each device. */
    get connections(): Map<string, import('@hyperswarm/secret-stream')>;
    /** @private */
    private _open;
    /** @private */
    private _close;
    /**
     * The devices to hold: the call's other participants, by their call keys.
     *
     * @param {Array<string | Uint8Array>} keys
     * @returns {void}
     */
    set(keys: Array<string | Uint8Array>): void;
    /**
     * Send a WebRTC description to a device, on its newest connection; dropped when there is none.
     *
     * @param {string | Uint8Array} key
     * @param {{ type: 'offer' | 'answer', sdp: string }} signal
     * @returns {void}
     */
    signal(key: string | Uint8Array, signal: {
        type: 'offer' | 'answer';
        sdp: string;
    }): void;
    /**
     * Tell every device how loud this one speaks, and each that connects later.
     *
     * @param {number} level
     * @returns {void}
     */
    level(level: number): void;
    /** @returns {Promise<void>} */
    suspend(): Promise<void>;
    /** @returns {Promise<void>} */
    resume(): Promise<void>;
    /** @private */
    private _bridge;
    /** @private */
    private _heard;
    /**
     * The newest open bridge to a device, and the newest of any state.
     *
     * @param {string} id  The device's key in hex.
     * @returns {{ open: Bridge | null, newest: Bridge | null }}
     * @private
     */
    private _scan;
    /** @private */
    private _announce;
}
