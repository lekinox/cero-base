/**
 * Device lists and saved topic writers both pack 32-byte public keys back to back.
 *
 * @param {Uint8Array | null} [bytes]
 * @returns {Uint8Array[]}
 */
export declare function hasKey(keys: any, key: any): Uint8Array[];
export declare function sameBytes(a: any, b: any): boolean;
export declare function keysIn(bytes: any): any[];
