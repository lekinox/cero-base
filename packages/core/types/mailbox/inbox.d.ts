import ReadyResource from 'ready-resource';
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
export declare function eraseMail(owner: any, key: any): Promise<boolean>;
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
    private _dk;
    box: import("./index.js").Box;
    onmessage: (message: Uint8Array) => unknown;
    onerror: (err: Error) => void;
    keep: boolean;
    timeout: number;
    /** @private */
    private _mail;
    /** @private */
    private _turns;
    /** @private */
    private _load;
    /** @private */
    private _behind;
    /** @private */
    private _reading;
    /** @private */
    private _kept;
    /** @private */
    private _handled;
    /** @private */
    private _erasing;
    /** @private */
    private _marking;
    /** @private */
    private _landing;
    /** @private */
    private _waiting;
    /** @private */
    private _siblings;
    /** @private */
    private _session;
    /** @private */
    private _discovery;
    /** @private */
    private _core;
    /**
     * @param {{ network: import('../network/index.js').Network, secret: Uint8Array, box: import('./index.js').Box, onmessage: (message: Uint8Array) => unknown, onerror: (err: Error) => void, keep?: boolean, timeout?: number, siblings?: () => Iterable<Inbox> }} opts  `siblings`: the other inboxes on its box at its address, as of the call.
     */
    constructor({ network, secret, box, onmessage, onerror, keep, timeout, siblings }: {
        network: import('../network/index.js').Network;
        secret: Uint8Array;
        box: import('./index.js').Box;
        onmessage: (message: Uint8Array) => unknown;
        onerror: (err: Error) => void;
        keep?: boolean;
        timeout?: number;
        siblings?: () => Iterable<Inbox>;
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
    private _unseal;
    /** @private */
    private _drop;
    /** @private */
    private _handle;
    /** @private */
    private _mark;
    /** @private */
    private _prune;
}
