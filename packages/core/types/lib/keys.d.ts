/**
 * A caller can refill the same public key buffer for a different peer.
 * @template T
 * @param {(key: Uint8Array) => T} derive
 * @returns {(key: Uint8Array) => T}
 */
export declare function byKey<T>(derive: (key: Uint8Array) => T): (key: Uint8Array) => T;
/** @type {(key: Uint8Array) => string} */
export declare const keyId: (key: Uint8Array) => string;
/** @type {(key: string | Uint8Array) => Uint8Array} */
export declare function toKey(key: string | Uint8Array<ArrayBufferLike>): Uint8Array<ArrayBufferLike>;
/** @type {(bytes?: Uint8Array | null) => Uint8Array[]} */
export declare function keysOf(bytes: Uint8Array<ArrayBufferLike>): Uint8Array<ArrayBufferLike>[];
/** @type {(keys: Uint8Array[], key: Uint8Array) => boolean} */
export declare function hasKey(keys: Uint8Array<ArrayBufferLike>[], key: Uint8Array<ArrayBufferLike>): boolean;
/** @type {(a?: Uint8Array | null, b?: Uint8Array | null) => boolean} */
export declare function sameBytes(a: Uint8Array<ArrayBufferLike>, b: Uint8Array<ArrayBufferLike>): boolean;
/**
 * @param {unknown} stamp
 * @returns {boolean} Whether it is a nonzero 32-bit epoch stamp.
 */
export declare function isStamp(stamp: unknown): boolean;
export declare function checkEpoch(stamp: any, entropy: any): void;
