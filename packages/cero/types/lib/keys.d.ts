/**
 * Device lists and saved topic writers both pack 32-byte public keys back to back.
 *
 * @param {Uint8Array | null} [bytes]
 * @returns {Uint8Array[]}
 */
export declare function keysIn(bytes?: Uint8Array | null): Uint8Array[];
