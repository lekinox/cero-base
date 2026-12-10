import ReadyResource from 'ready-resource';
export type Resolved = {
    key: Buffer;
    encryptionKey: Buffer | null;
};
/**
 * @typedef {{ key: Buffer, encryptionKey: Buffer | null }} Resolved
 */
/**
 * HTTP server that turns a string file id into a renderable localhost URL. It listens once ready.
 */
export declare class FileServer extends ReadyResource {
    resolve: (coreKey: Buffer, info: object) => Resolved | null | Promise<Resolved | null>;
    /** @type {import('hypercore-blob-server')} */
    server: import('hypercore-blob-server');
    /**
     * @param {object} opts
     * @param {import('corestore')} opts.store
     * @param {(coreKey: Buffer, info: object) => Resolved | null | Promise<Resolved | null>} opts.resolve
     */
    constructor({ store, resolve }: {
        store: import('corestore');
        resolve: (coreKey: Buffer, info: object) => Resolved | null | Promise<Resolved | null>;
    });
    /** @returns {number} */
    get port(): number;
    /** @private */
    private _open;
    /**
     * Build a renderable localhost URL for a string file id.
     *
     * @param {string} id
     * @returns {string}
     */
    getLink(id: string): string;
    /** @private */
    private _close;
}
