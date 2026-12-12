/**
 * The address a secret owns: share it, anyone can send to it, only the secret opens.
 *
 * @param {Uint8Array} secret
 * @returns {string}
 */
export declare function address(secret: Uint8Array): string;
