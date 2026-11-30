import ReadyResource from 'ready-resource';
/** @type {(key: string | Uint8Array) => Uint8Array} */
export declare function toKey(key: string | Uint8Array<ArrayBufferLike>): Uint8Array<ArrayBufferLike>;
/** @type {(key: string | Uint8Array) => string} */
export declare function toId(key: string | Uint8Array<ArrayBufferLike>): string;
export type Conn = {
    stream: import('@hyperswarm/secret-stream');
    /**
     * The timestamp this side sent.
     */
    local: number;
    /**
     * The timestamp the other side sent, 0 until it does.
     */
    remote: number;
    established: boolean;
    /**
     * When a packet last came, 0 until it opens.
     */
    heard: number;
    timer: ReturnType<typeof setTimeout> | null;
    tick: ReturnType<typeof setInterval> | null;
};
export type Peer = {
    id: string;
    key: Uint8Array;
    /**
     * Whether this side holds the lower key, whose timestamps break ties.
     */
    lower: boolean;
    attempts: number;
    /**
     * A dial goes through a relay.
     */
    forced: boolean;
    /**
     * When the open connection opened.
     */
    up: number;
    /**
     * When the last one closed.
     */
    down: number;
    timer: ReturnType<typeof setTimeout> | null;
    dialing: Conn | null;
    current: Conn | null;
    conns: Set<Conn>;
};
/**
 * @typedef {object} Conn
 * @property {import('@hyperswarm/secret-stream')} stream
 * @property {number} local  The timestamp this side sent.
 * @property {number} remote  The timestamp the other side sent, 0 until it does.
 * @property {boolean} established
 * @property {number} heard  When a packet last came, 0 until it opens.
 * @property {ReturnType<typeof setTimeout> | null} timer
 * @property {ReturnType<typeof setInterval> | null} tick
 *
 * @typedef {object} Peer
 * @property {string} id
 * @property {Uint8Array} key
 * @property {boolean} lower  Whether this side holds the lower key, whose timestamps break ties.
 * @property {number} attempts
 * @property {boolean} forced  A dial goes through a relay.
 * @property {number} up  When the open connection opened.
 * @property {number} down  When the last one closed.
 * @property {ReturnType<typeof setTimeout> | null} timer
 * @property {Conn | null} dialing
 * @property {Conn | null} current
 * @property {Set<Conn>} conns
 */
/**
 * One live connection to each key in a set, on a DHT the caller owns, under the caller's key pair.
 * Both sides dial; of two connections opening at once, the newer by the lower key's clock stays,
 * and one that still carries packets is never replaced. Events: `'connection'(stream)`,
 * `'disconnection'(stream)`, `'gone'(key)` once no connection to the key is open or opening.
 */
export declare class Peers extends ReadyResource {
    /** @type {import('hyperdht')} */
    dht: import('hyperdht');
    keyPair: {
        publicKey: Uint8Array;
        secretKey: Uint8Array;
    };
    /** @type {Uint8Array[] | null} */
    relayThrough: Uint8Array[] | null;
    /** @type {Set<string>} The keys held, in hex. */
    keys: Set<string>;
    suspended: boolean;
    /** @private */
    _started;
    /** @private @type {Map<string, Peer>} */
    _peers;
    /** @private */
    _clock;
    /** @private */
    _onupdate;
    /** @private */
    _server;
    /**
     * @param {import('hyperdht')} dht
     * @param {{ publicKey: Uint8Array, secretKey: Uint8Array }} keyPair
     * @param {{ relayThrough?: Array<string | Uint8Array> | null }} [opts]  Blind relay keys, for a pair that cannot connect directly.
     */
    constructor(dht: import('hyperdht'), keyPair: {
        publicKey: Uint8Array;
        secretKey: Uint8Array;
    }, { relayThrough }?: {
        relayThrough?: Array<string | Uint8Array> | null;
    });
    /** @returns {Map<string, import('@hyperswarm/secret-stream')>} The open connection to each key, by key in hex. */
    get connections(): Map<string, import('@hyperswarm/secret-stream')>;
    /**
     * Whether a connection to `key` is open or opening.
     *
     * @param {string | Uint8Array} key
     * @returns {boolean}
     */
    connecting(key: string | Uint8Array): boolean;
    /** @private */
    private _open;
    /** @private */
    private _close;
    /**
     * Hold a connection to `key` until it is removed, dialed as soon as the instance opens. Its own key
     * is skipped.
     *
     * @param {string | Uint8Array} key
     * @returns {void}
     */
    add(key: string | Uint8Array): void;
    /**
     * Drop `key`: its connection closes and it is not dialed again.
     *
     * @param {string | Uint8Array} key
     * @returns {void}
     */
    remove(key: string | Uint8Array): void;
    /**
     * Hold exactly these keys.
     *
     * @param {Array<string | Uint8Array>} keys
     * @returns {void}
     */
    set(keys: Array<string | Uint8Array>): void;
    /**
     * Close every connection and keep the keys: nothing dials or is let in until `resume()`.
     *
     * @returns {Promise<void>}
     */
    suspend(): Promise<void>;
    /**
     * Dial every key again at once.
     *
     * @returns {Promise<void>}
     */
    resume(): Promise<void>;
    /** @private */
    private _wanted;
    /** @private */
    private _relay;
    /** @private */
    private _now;
    /** @private */
    private _dial;
    /** @private */
    private _accept;
    /** @private */
    private _attach;
    /** @private */
    private _watch;
    /** @private */
    private _established;
    /** @private */
    private _pick;
    /** @private */
    private _closed;
    /** @private */
    private _retry;
    /** @private */
    private _update;
    /** @private */
    private _drop;
}
