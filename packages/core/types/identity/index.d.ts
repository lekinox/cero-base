import ReadyResource from 'ready-resource';
export type KeyPair = {
    publicKey: Uint8Array;
    secretKey: Uint8Array;
    id: string;
};
export type IdentityOpts = {
    /**
     * The phrase's entropy, 16 or 32 bytes: the identity it writes. A fresh one without, unless `proof` or `bare` is given.
     */
    seed?: Uint8Array | null;
    /**
     * Sizes a fresh seed.
     */
    words?: 12 | 24;
    /**
     * This device's signing keypair, a fresh one by default.
     */
    device?: KeyPair;
    /**
     * With `proof`: the identity as a stored or linked device holds it.
     */
    publicKey?: Uint8Array;
    /**
     * With `proof`: its root encryption key.
     */
    encryptionKey?: Uint8Array | null;
    /**
     * The device's chain of attestations back to `publicKey`; `INVALID` unless it chains `device` to it.
     */
    proof?: Uint8Array;
    /**
     * With no `seed` and no `proof`: a device with no identity yet. It signs as itself, its own key standing for the identity, until one attests it.
     */
    bare?: boolean;
};
export type Verified = {
    identity: Uint8Array;
    device: Uint8Array;
};
/**
 * @typedef {{ publicKey: Uint8Array, secretKey: Uint8Array, id: string }} KeyPair
 *
 * @typedef {object} IdentityOpts
 * @property {Uint8Array | null} [seed]           The phrase's entropy, 16 or 32 bytes: the identity it writes. A fresh one without, unless `proof` or `bare` is given.
 * @property {12 | 24} [words]                    Sizes a fresh seed.
 * @property {KeyPair} [device]                   This device's signing keypair, a fresh one by default.
 * @property {Uint8Array} [publicKey]             With `proof`: the identity as a stored or linked device holds it.
 * @property {Uint8Array | null} [encryptionKey]  With `proof`: its root encryption key.
 * @property {Uint8Array} [proof]                 The device's chain of attestations back to `publicKey`; `INVALID` unless it chains `device` to it.
 * @property {boolean} [bare]                     With no `seed` and no `proof`: a device with no identity yet. It signs as itself, its own key standing for the identity, until one attests it.
 *
 * @typedef {{ identity: Uint8Array, device: Uint8Array }} Verified
 */
/**
 * A user identity, as one of its devices holds it. The identity's secret key signs exactly one
 * thing, a device's first proof, and is never kept: everything else is signed by the device key
 * and carries the proof, so a stolen device leaks only itself. `device` and `seed` are there
 * from the start; the keys it derives are null until ready, and none changes after. It holds
 * nothing open.
 */
export declare class Identity extends ReadyResource {
    /**
     * Canonical z32-encoded public key.
     *
     * @type {string | null}
     */
    id: string | null;
    /** @type {Uint8Array | null} */
    publicKey: Uint8Array | null;
    /**
     * Symmetric key for encrypting per-identity payloads.
     *
     * @type {Uint8Array | null}
     */
    encryptionKey: Uint8Array | null;
    /**
     * Hash of the public key — used as the swarm topic.
     *
     * @type {Uint8Array | null}
     */
    topic: Uint8Array | null;
    /** @type {KeyPair} */
    device: KeyPair;
    /** @type {Uint8Array | null} */
    proof: Uint8Array | null;
    /**
     * The phrase's entropy: on the device that created or recovered the identity, never on a linked one.
     *
     * @type {Uint8Array | null}
     */
    seed: Uint8Array | null;
    /** @param {IdentityOpts} [opts] */
    constructor({ seed, words, device, publicKey, encryptionKey, proof, bare }?: IdentityOpts);
    /** @private */
    private _open;
    /**
     * Redacted — the device secret, encryptionKey and seed must never reach JSON.stringify or a
     * structured logger.
     *
     * @returns {{ id: string }}
     */
    toJSON(): {
        id: string;
    };
    /**
     * A proof over `data`: this device's signature, under its chain to the identity.
     *
     * @param {Uint8Array} data
     * @returns {Uint8Array}
     */
    sign(data: Uint8Array): Uint8Array;
    /**
     * A proof for a new device: this device attests it, one link further down the chain.
     *
     * @param {Uint8Array} publicKey
     * @returns {Uint8Array}
     */
    link(publicKey: Uint8Array): Uint8Array;
    /**
     * Open a sealed box addressed to this device.
     *
     * @param {Uint8Array} sealed
     * @returns {Uint8Array | null}
     */
    unseal(sealed: Uint8Array): Uint8Array | null;
    /**
     * Render the underlying seed as a BIP-39 mnemonic phrase.
     *
     * @returns {string}
     */
    toPhrase(): string;
    /**
     * The keys a proof chains through: the identity, then each device down to the signer.
     *
     * @param {Uint8Array} proof
     * @returns {Uint8Array[]}  Empty when it is not a proof.
     */
    static chain(proof: Uint8Array): Uint8Array[];
    /**
     * The identity keypair a seed writes, for what only the identity itself may sign: the pointer
     * core it is created with. Nothing else ever takes it.
     *
     * @param {Uint8Array} seed
     * @returns {Promise<{ publicKey: Uint8Array, secretKey: Uint8Array }>}
     */
    static keyPair(seed: Uint8Array): Promise<{
        publicKey: Uint8Array;
        secretKey: Uint8Array;
    }>;
    /**
     * Who signed `data`: the identity a proof chains to and the device that signed, or null.
     *
     * @param {Uint8Array} proof
     * @param {Uint8Array | null} [data]        What the proof signs; null verifies the chain alone.
     * @param {Uint8Array | null} [publicKey]   The identity expected, any when omitted.
     * @returns {Verified | null}
     */
    static verify(proof: Uint8Array, data?: Uint8Array | null, publicKey?: Uint8Array | null): Verified | null;
    /**
     * The seed a BIP-39 phrase writes out.
     *
     * @param {string} phrase
     * @returns {Uint8Array}
     */
    static toSeed(phrase: string): Uint8Array;
    /**
     * A seed written out as a BIP-39 phrase.
     *
     * @param {Uint8Array} seed
     * @returns {string}
     */
    static toPhrase(seed: Uint8Array): string;
    /**
     * Seal a message to a device's Ed25519 public key (sealed box over the curve25519 conversion).
     *
     * @param {Uint8Array} publicKey
     * @param {Uint8Array} message
     * @returns {Uint8Array}
     */
    static seal(publicKey: Uint8Array, message: Uint8Array): Uint8Array;
    /**
     * Whether a box can be sealed to this key: one that is no point on the curve holds no secret.
     *
     * @param {Uint8Array} publicKey
     * @returns {boolean}
     */
    static sealable(publicKey: Uint8Array): boolean;
    /**
     * Generate a fresh Ed25519 keypair (for devices, writers, blind invites).
     *
     * @returns {KeyPair}
     */
    static randomKeyPair(): KeyPair;
    /**
     * N bytes from a CSPRNG.
     *
     * @param {number} [length]
     * @returns {Uint8Array}
     */
    static randomBytes(length?: number): Uint8Array;
}
