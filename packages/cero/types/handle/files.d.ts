import { Blobs } from '@cero-base/core/blobs';
export declare const files: {
    /** @private */
    _link(id: any): any;
    /**
     * @param {Uint8Array} coreKey
     * @param {object} info
     * @returns {{ key: Uint8Array, encryptionKey: Uint8Array } | null}
     * @private
     */
    _resolveCore(coreKey: Uint8Array, info: object): {
        key: Uint8Array;
        encryptionKey: Uint8Array;
    } | null;
    /** @private */
    _baseBlobs(): any;
    /** @private */
    _makeBlobs(name: any, encryptionKey: any, stamp: any): Blobs;
    /**
     * Remember the blob-core key a file id points at so the file server can open the core.
     *
     * @param {string} id
     * @param {number} [stamp]
     * @private
     */
    _registerBlobCore(id: string, stamp?: number): void;
    /**
     * The bytes of a file this handle holds, fetched from a peer when this device lacks them.
     *
     * @param {string} id
     * @returns {Promise<Uint8Array>}
     * @private
     */
    _bytes(id: string): Promise<Uint8Array>;
    /** @private */
    _blobCoreKey(stamp: any): any;
};
