export declare const children: {
    /**
     * Create a new child handle of `type`. Owner-flow — generates a fresh writer, adds it as a
     * writer + member, and registers the child on the parent's `handles` collection.
     *
     * @param {string} type
     * @param {CreateChildOpts} [opts]
     * @returns {Promise<Handle>}
     * @private
     */
    _create(type: string, { name }?: CreateChildOpts): Promise<Handle>;
    /**
     * Get an open child by id, or re-open it. Concurrent calls for the same id share one
     * in-flight load, so the child is built — and `handle` emitted — exactly once.
     *
     * @param {string} type
     * @param {string} id
     * @returns {Promise<Handle>}
     * @private
     */
    _load(type: string, id: string): Promise<Handle>;
    /**
     * Reconstruct a child handle by id. Reuses the stored writer keypair if available; otherwise
     * stores a fresh one, and a device that may write claims its seat with it.
     *
     * @param {string} type
     * @param {string} id
     * @returns {Promise<Handle>}
     * @private
     */
    _reopen(type: string, id: string): Promise<Handle>;
    /** @private */
    _adopt(child: any, info: any): void;
    /** @private */
    _seats(child: any): void;
    /** @private */
    _hookType(ref: any, attach: any, opts: any): () => void;
    /**
     * @param {string} id
     * @param {KeyPair | { publicKey: Uint8Array, secretKey: Uint8Array } | null} keyPair
     * @returns {Promise<void>}
     * @private
     */
    _saveKeyPair(id: string, keyPair: KeyPair | {
        publicKey: Uint8Array;
        secretKey: Uint8Array;
    } | null, invite: any): Promise<void>;
    /**
     * @param {string} id
     * @returns {Promise<{ publicKey: Uint8Array, secretKey: Uint8Array } | null>}
     * @private
     */
    _loadKeyPair(id: string): Promise<{
        publicKey: Uint8Array;
        secretKey: Uint8Array;
    } | null>;
};
