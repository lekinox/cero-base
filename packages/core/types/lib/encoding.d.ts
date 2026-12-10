/**
 * Decode `buf`, or null for no buffer or one that does not decode.
 *
 * @template T
 * @param {import('compact-encoding').Encoder<T>} encoding
 * @param {Uint8Array | null | undefined} buf
 * @returns {T | null}
 */
export declare function tryDecode<T>(encoding: import('compact-encoding').Encoder<T>, buf: Uint8Array | null | undefined): T | null;
/**
 * An encoding of an object: the named fields in order, each with its own encoding.
 *
 * @template T
 * @param {Array<[string, import('compact-encoding').Encoder<unknown>]>} fields
 * @returns {import('compact-encoding').Encoder<T>}
 */
export declare function struct<T>(fields: Array<[string, import('compact-encoding').Encoder<unknown>]>): import('compact-encoding').Encoder<T>;
