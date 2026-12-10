/**
 * A key's z32 id, encoded once per buffer.
 *
 * @param {Uint8Array} key
 * @returns {string}
 */
export declare function keyId(key: Uint8Array): string;
/** @type {(key: string | Uint8Array) => Uint8Array} */
export declare function toKey(key: string | Uint8Array<ArrayBufferLike>): Uint8Array<ArrayBufferLike>;
