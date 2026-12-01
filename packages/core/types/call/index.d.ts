import ReadyResource from 'ready-resource';
import { Peers } from './peers.js';
import { Bridge } from './bridge.js';
export { Peers, Bridge };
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
    _peers;
    /** @type {import('hyperdht')} */
    dht: import('hyperdht');
    id: Uint8Array<ArrayBufferLike>;
    /** @type {Map<string, number>} The local port of each device, by key in hex, from its `'peer'` to its `'peer-close'`. */
    peers: Map<string, number>;
    /** @private @type {Map<Bridge, string>} Oldest first. */
    _bridges;
    /** @private */
    _level;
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
    /** @private */
    private _current;
    /** @private */
    private _newest;
    /** @private */
    private _announce;
    /** @private */
    private _replay;
}
