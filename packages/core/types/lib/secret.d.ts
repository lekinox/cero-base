/**
 * Keep protected keys in protected memory and ordinary secrets out of the shared buffer pool.
 * @template {Uint8Array | null | undefined} T
 * @param {T} bytes
 * @returns {T}
 */
export declare function copyKey<T extends Uint8Array | null | undefined>(bytes: T): T;
/**
 * @template {{ publicKey: Uint8Array, secretKey: Uint8Array }} T
 * @param {T} pair
 * @returns {T}
 */
export declare function copyPair<T extends {
    publicKey: Uint8Array;
    secretKey: Uint8Array;
}>(pair: T): T;
