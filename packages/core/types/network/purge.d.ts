/**
 * Purge a core of a store a network replicates, never while a peer's request for it is under way.
 * One purge of a core at a time.
 *
 * @param {import('corestore')} store
 * @param {Uint8Array} key
 * @returns {Promise<Uint8Array[]>} The discovery keys purged, as `store.purge`.
 */
export declare function purge(store: import('corestore'), key: Uint8Array): Promise<Uint8Array[]>;
export declare function guard(store: any): void;
