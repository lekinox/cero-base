import ReadyResource from 'ready-resource';
/**
 * The keypair behind the address a secret owns.
 *
 * @param {Uint8Array} secret
 * @returns {{ publicKey: Uint8Array, secretKey: Uint8Array }}
 */
export declare function keyPair(secret: Uint8Array): {
    publicKey: Uint8Array;
    secretKey: Uint8Array;
};
/**
 * A time over MAX_AGE ago, so what waits on it is given up; a value that is no time is not.
 *
 * @param {number} [time]
 * @param {number} [now]
 * @returns {boolean}
 */
export declare function aged(time?: number, now?: number): boolean;
/**
 * Erase the core a message travelled in, once nothing reads it. Corestore leaves a core that
 * still has a session open, and that is an error here, not silence. Nothing is erased once `live`
 * says no, or the store is closing. Resolves true once no such core is stored.
 *
 * @param {import('corestore')} store
 * @param {Uint8Array} key
 * @param {() => boolean} [live]
 * @returns {Promise<boolean>}
 */
export declare function erase(store: import('corestore'), key: Uint8Array, live?: () => boolean): Promise<boolean>;
/**
 * Erase as `erase` does, holding the erase in `pending` until it settles, so a close can wait for it.
 *
 * @param {Set<Promise<boolean>>} pending
 * @param {import('corestore')} store
 * @param {Uint8Array} key
 * @param {() => boolean} [live]
 * @returns {Promise<boolean>}
 */
export declare function trackErase(pending: Set<Promise<boolean>>, store: import('corestore'), key: Uint8Array, live?: () => boolean): Promise<boolean>;
/**
 * Receives at the address a secret owns, direct from the sender or from a mirror. A message is
 * kept in `box` from before its block is read until `onmessage` resolves, as a row naming its
 * core, never the message, and its id stays there for MAX_AGE once handled; one that does not
 * open in time, or that `onmessage` resolves `false` on, is dropped.
 * A core the inbox fetched is erased once dropped, or once handled with `keep` false; one this
 * device held already is left alone, and so is one whose message is found at a start in a row
 * written before its block was read: that row does not say the inbox fetched it, so nothing is
 * erased for it, whatever `keep` says or `onmessage` resolves.
 */
export declare class Inbox extends ReadyResource {
    network: import("../index.js").Network;
    keyPair: {
        publicKey: Uint8Array;
        secretKey: Uint8Array;
    };
    address: Uint8Array<ArrayBufferLike>;
    /** @private */
    _dk;
    box: import("./index.js").Box;
    _onMessage: (message: Uint8Array) => unknown;
    onerror: (err: Error) => void;
    keep: boolean;
    _timeout: number;
    /** @private */
    _mail;
    /** @private */
    _turns;
    /** @private */
    _load;
    /** @private */
    _behind;
    /** @private */
    _reading;
    /** @private */
    _kept;
    /** @private */
    _handled;
    /** @private */
    _erasing;
    /** @private */
    _landing;
    /** @private */
    _waiting;
    /** @private */
    _after;
    /** @private */
    _siblings;
    /** @private */
    _session;
    /** @private */
    _discovery;
    /** @private */
    _core;
    /**
     * @param {{ network: import('../network/index.js').Network, secret: Uint8Array, box: import('./index.js').Box, onmessage: (message: Uint8Array) => unknown, onerror: (err: Error) => void, keep?: boolean, timeout?: number, after?: Promise<void>[], siblings?: () => Inbox[] }} opts  `after`: closes to wait for before it opens. `siblings`: the other inboxes on its box at its address, as of the call.
     */
    constructor({ network, secret, box, onmessage, onerror, keep, timeout, after, siblings }: {
        network: import('../network/index.js').Network;
        secret: Uint8Array;
        box: import('./index.js').Box;
        onmessage: (message: Uint8Array) => unknown;
        onerror: (err: Error) => void;
        keep?: boolean;
        timeout?: number;
        after?: Promise<void>[];
        siblings?: () => Inbox[];
    });
    /**
     * @param {string} id
     * @param {Partial<import('./index.js').Mail>} [extra]
     * @returns {Promise<unknown>}
     * @private
     */
    private _putRow;
    /** @private */
    private _open;
    /** @private */
    private _close;
    /**
     * Take over the reads an inbox that closed at this address left unsettled: each waits for its
     * block as it did there, so one that lands after that close is still handed over.
     *
     * @returns {Promise<void>}
     */
    inherit(): Promise<void>;
    /** @private */
    private _keep;
    /** @private */
    private _onannounce;
    /**
     * @param {string} id
     * @param {Promise<{ id: string, message: Uint8Array, fetched: boolean } | null | undefined>} landing
     * @param {() => void} [done]  Called once the read settles, before the next one is started.
     * @private
     */
    private _runRead;
    /** @private */
    private _next;
    /** @private */
    private _settle;
    /** @private */
    private _read;
    /** @private */
    private _land;
    /** @private */
    private _resume;
    /** @private */
    private _unseal;
    /** @private */
    private _drop;
    /** @private */
    private _handle;
    /** @private */
    private _prune;
}
