/**
 * Generate a short opaque id (z32-encoded 16 random bytes).
 *
 * @returns {string}
 */
export declare function genId(): string;
/**
 * A key's z32 id, encoded once per buffer.
 *
 * @param {Uint8Array} key
 * @returns {string}
 */
export declare function keyId(key: Uint8Array): string;
/** @type {(key: string | Uint8Array) => Uint8Array} */
export declare function toKey(key: string | Uint8Array<ArrayBufferLike>): Uint8Array<ArrayBufferLike>;
/**
 * An ed25519 public key as the curve25519 key a box is sealed to, once per buffer.
 *
 * @param {Uint8Array} publicKey
 * @returns {Uint8Array | null}  Null for a key nothing can be sealed to.
 */
export declare function toCurvePk(publicKey: Uint8Array): Uint8Array | null;
/**
 * Wait for `promise`, at most `ms`.
 *
 * @param {Promise<unknown>} promise
 * @param {number} ms
 * @returns {Promise<void>}
 */
export declare function capped(promise: Promise<unknown>, ms: number): Promise<void>;
/**
 * @template T
 * @param {Promise<T>} promise
 * @param {number} [ms]
 * @returns {Promise<{ v: T } | null>}
 */
export declare function bounded<T>(promise: Promise<T>, ms?: number): Promise<{
    v: T;
} | null>;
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
/**
 * Run `fn` after the one queued under `id`, dropping the entry once the last one settles.
 *
 * @template T
 * @param {Map<string, Promise<unknown>>} map
 * @param {string} id
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export declare function keyedTurn<T>(map: Map<string, Promise<unknown>>, id: string, fn: () => Promise<T>): Promise<T>;
/**
 * Resolve the first value `check` gives that is not undefined, checked now and on every event.
 *
 * @template T
 * @param {import('events').EventEmitter} emitter
 * @param {string[]} events
 * @param {() => T | undefined | Promise<T | undefined>} check
 * @param {{ timeout?: number, label?: string, onClose?: () => Error, onTimeout?: () => T, coalesce?: boolean }} [opts]  `coalesce`: events during a check run it once more, not once each.
 * @returns {Promise<T>}  Rejects when the emitter closes or `timeout` ms pass, unless `onClose` or `onTimeout` says otherwise.
 */
export declare function awaitEvent<T>(emitter: import('events').EventEmitter, events: string[], check: () => T | undefined | Promise<T | undefined>, { timeout, label, onClose, onTimeout, coalesce }?: {
    timeout?: number;
    label?: string;
    onClose?: () => Error;
    onTimeout?: () => T;
    coalesce?: boolean;
}): Promise<T>;
export type Ref = {
    name: string;
    kind: string;
    verb: string;
    col: string;
    meta: {
        kind?: string;
        verb?: string;
    };
};
/**
 * @typedef {{ name: string, kind: string, verb: string, col: string, meta: { kind?: string, verb?: string } }} Ref
 */
/**
 * @param {string} ns
 * @param {Record<string, { kind?: string, verb?: string }>} refs
 * @returns {Map<string, Ref>}
 */
export declare function buildRefs(ns: string, refs: Record<string, {
    kind?: string;
    verb?: string;
}>): Map<string, Ref>;
/**
 * @param {Map<string, Ref>} map
 * @param {string} name
 * @returns {Ref}
 */
export declare function resolveRef(map: Map<string, Ref>, name: string): Ref;
