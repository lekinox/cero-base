import { Blobs } from '@cero-base/core/blobs';
import { FileServer } from '@cero-base/core/blobs/server';
export type Database = import('@cero-base/core/database').Database;
export type Network = import('@cero-base/core/network').Network;
export type RawBlobId = import('@cero-base/core/blobs/codec').RawBlobId;
export type FilesOpts = {
    /**
     * The handle's database.
     */
    db: Database;
    network: Network;
    /**
     * The root's files, null on the root: its keys and its server serve every handle.
     */
    root: Files | null;
    onerror: (err: Error) => void;
};
export type FilesSnapshot = {
    /**
     * What this handle lent the file server, a core or one file on it, by the stamp of its key.
     */
    cores: Record<string, number>;
    /**
     * The stamps of the blob stores it has open.
     */
    blobs: number[];
    /**
     * The file server's port, on the root once it is built.
     */
    port: number | null;
};
/**
 * @typedef {import('@cero-base/core/database').Database} Database
 * @typedef {import('@cero-base/core/network').Network} Network
 * @typedef {import('@cero-base/core/blobs/codec').RawBlobId} RawBlobId
 *
 * @typedef {object} FilesOpts
 * @property {Database} db                    The handle's database.
 * @property {Network} network
 * @property {Files | null} root              The root's files, null on the root: its keys and its server serve every handle.
 * @property {(err: Error) => void} onerror
 *
 * @typedef {object} FilesSnapshot
 * @property {Record<string, number>} cores   What this handle lent the file server, a core or one file on it, by the stamp of its key.
 * @property {number[]} blobs                 The stamps of the blob stores it has open.
 * @property {number | null} port             The file server's port, on the root once it is built.
 */
/**
 * A handle's files: its blob stores, one per rotation epoch, and the keys it lends the device's file
 * server, which the root's holds.
 */
export declare class Files {
    /** @private */
    _db;
    /** @private */
    _network;
    /** @private */
    _root;
    /** @private */
    _onerror;
    /** @private @type {Map<string, Uint8Array>} */
    _keys;
    /** @private @type {FileServer | null} */
    _server;
    /** @private @type {Map<number, Blobs>} */
    _blobs;
    /** @private @type {Map<string, number>} */
    _lent;
    /** @private */
    _closed;
    /** @param {FilesOpts} opts */
    constructor({ db, network, root, onerror }: FilesOpts);
    /**
     * The device's file server, the root's on every handle.
     *
     * @returns {FileServer}
     */
    get server(): FileServer;
    /**
     * The blob store new files land in, at the current rotation epoch.
     *
     * @returns {Blobs}
     */
    get blobs(): Blobs;
    /**
     * Lend the database's core to the file server, and on the root start serving.
     *
     * @returns {Promise<void>}
     */
    open(): Promise<void>;
    /**
     * Take back what this handle lent, then close its blob stores, and on the root the server.
     *
     * @returns {Promise<void>}
     */
    close(): Promise<void>;
    /**
     * A file's url on this device's file server.
     *
     * @param {string} id
     * @returns {string}
     */
    link(id: string): string;
    /**
     * The key the file server opens a core with, null for a core nobody here lent.
     *
     * @param {Uint8Array} coreKey
     * @param {{ blob?: RawBlobId, type?: string }} info
     * @returns {{ key: Uint8Array, encryptionKey: Uint8Array } | null}
     */
    resolve(coreKey: Uint8Array, info: {
        blob?: RawBlobId;
        type?: string;
    }): {
        key: Uint8Array;
        encryptionKey: Uint8Array;
    } | null;
    /**
     * Lend the file server the key of a file a row names, by the stamp its row carries.
     *
     * @param {string} id
     * @param {number} [stamp]  Looked up in the `files` rows when the row is a file field's.
     */
    register(id: string, stamp?: number): void;
    /**
     * The bytes of a file this handle holds, fetched from a peer when this device lacks them.
     *
     * @param {string} id
     * @returns {Promise<Uint8Array>}
     */
    bytes(id: string): Promise<Uint8Array>;
    /**
     * Plain data: what this handle lent and has open, nothing live.
     *
     * @returns {FilesSnapshot}
     */
    toJSON(): FilesSnapshot;
    /** @private */
    private _make;
    /** @private */
    private _lend;
    /** @private */
    private _key;
}
