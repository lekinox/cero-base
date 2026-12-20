import Autobee from 'autobee';
/**
 * Encryption key for a rotation epoch's blob cores.
 *
 * @param {Uint8Array} entropy
 * @returns {Uint8Array}
 */
export declare function blobEpochKey(entropy: Uint8Array): Uint8Array;
/**
 * @param {Uint8Array} key  The writer core's key.
 * @param {number} index
 * @returns {string}
 */
export declare function plainId(key: Uint8Array, index: number): string;
/** @type {import('compact-encoding').Encoder<Array<{ id: string, box: Uint8Array }>>} */
export declare const wraps: import('compact-encoding').Encoder<Array<{
    id: string;
    box: Uint8Array;
}>>;
/**
 * Wire codec for locally persisted / pairing-delivered epoch secrets.
 *
 * @type {import('compact-encoding').Encoder<Array<{ epoch: number, stamp: number, entropy: Uint8Array }>>}
 */
export declare const epochEntries: import('compact-encoding').Encoder<Array<{
    epoch: number;
    stamp: number;
    entropy: Uint8Array;
}>>;
/**
 * Prime a keyring from a local core's persisted epoch stash.
 *
 * @param {Keyring} keyring
 * @param {import('hypercore')} local
 * @returns {Promise<void>}
 */
export declare function loadEpochs(keyring: Keyring, local: import('hypercore')): Promise<void>;
/**
 * A rotation announcement's envelope list — one box per device row, sealed to its device key and
 * addressed by its writer id.
 *
 * @param {Array<{ id: string, key: Uint8Array }>} devices
 * @param {Uint8Array} secret
 * @returns {Array<{ id: string, box: Uint8Array }>}
 */
export declare function seal(devices: Array<{
    id: string;
    key: Uint8Array;
}>, secret: Uint8Array): Array<{
    id: string;
    box: Uint8Array;
}>;
/**
 * @param {import('../identity/index.js').Identity} identity  Whose device key opens the box.
 * @param {string} id  This device's writer id in the database.
 * @param {Uint8Array} wrapped
 * @returns {Generator<Uint8Array, void, unknown>}
 */
export declare function opened(identity: import('../identity/index.js').Identity, id: string, wrapped: Uint8Array): Generator<Uint8Array, void, unknown>;
/**
 * Per-database registry of rotation epochs.
 */
export declare class Keyring {
    /** @type {Map<number, Uint8Array>} stamp → entropy */
    entropies: Map<number, Uint8Array>;
    /** @type {Map<number, number>} stamp → apply-order sequence */
    seqs: Map<number, number>;
    /** @type {Map<number, Uint8Array>} stamp → hash of its entropy, the commitment a row carries */
    commits: Map<number, Uint8Array>;
    /** stamp used for new blocks, picked from the epoch rows (rotation.js) */
    current: number;
    /** sequence of the current epoch (0 = base era) */
    seq: number;
    /** @type {(() => void) | null} called when an epoch is learned or dropped */
    onchange: (() => void) | null;
    /** @type {((stamp: number) => Uint8Array | null) | null} asked for a key a block needs and it lacks */
    onmiss: ((stamp: number) => Uint8Array | null) | null;
    /** @private */
    private _all;
    constructor();
    /** @returns {Array<{ epoch: number, stamp: number, entropy: Uint8Array }>} ascending by seq */
    all(): Array<{
        epoch: number;
        stamp: number;
        entropy: Uint8Array;
    }>;
    /**
     * @param {number} stamp
     * @param {Uint8Array} entropy
     * @param {number} [seq]  Apply-order sequence.
     */
    add(stamp: number, entropy: Uint8Array, seq?: number): void;
    /**
     * @param {number} stamp
     * @returns {Uint8Array | null}
     */
    entropy(stamp: number): Uint8Array | null;
    /**
     * Forget an epoch (used to undo an add whose persistence failed).
     *
     * @param {number} stamp
     */
    remove(stamp: number): void;
}
/**
 * Autobee with a rotation keyring. Every provider autobee constructs (view/system factory,
 * foreign cores, ActiveWriters) picks the epochs up through the patched base class, which asks
 * this instance for `keyId` and `getEntropy`.
 */
export declare class EpochAutobee extends Autobee {
    /** @type {Keyring | null} */
    keyring: Keyring | null;
    /** @type {Set<string>} the writer blocks read in plain, by `plainId` */
    plain: Set<string>;
    /** @private */
    private _epochStalled;
    /** @private */
    private _epochParked;
    /** @private */
    private _epochWake;
    /**
     * @param {import('corestore')} store
     * @param {Uint8Array | null} key
     * @param {{ keyring?: Keyring } & Record<string, unknown>} [handlers]  Autobee's options, plus the keyring.
     */
    constructor(store: import('corestore'), key: Uint8Array | null, handlers?: {
        keyring?: Keyring;
    } & Record<string, unknown>);
    /**
     * Blind Peering requests all local cores, even before the room has a trusted head.
     * @param {{ wait?: boolean, local?: boolean, all?: boolean, recursive?: boolean, timeout?: number }} [opts]
     * @returns {Promise<{ key: Uint8Array, writers: Uint8Array[], views: Uint8Array[] }>}
     */
    cores(opts?: {
        wait?: boolean;
        local?: boolean;
        all?: boolean;
        recursive?: boolean;
        timeout?: number;
    }): Promise<{
        key: Uint8Array;
        writers: Uint8Array[];
        views: Uint8Array[];
    }>;
    /** @returns {number} the key id new blocks are written with */
    get keyId(): number;
    /** @param {number} id @param {{ key?: Uint8Array }} [ctx] @returns {Promise<Uint8Array>} */
    getEntropy(id: number, ctx?: {
        key?: Uint8Array;
    }): Promise<Uint8Array>;
    /**
     * @template T
     * @param {() => Promise<T>} pass
     * @param {T} fallback  What a pass parked on an unknown epoch resolves.
     * @returns {Promise<T>}
     * @private
     */
    private _park;
    /** @private */
    private _bumpPendingWriters;
    /** @private */
    private _applyWakeupHints;
    /** @private */
    private _scheduleEpochWake;
}
