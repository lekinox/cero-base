import { Readable } from 'streamx';
export declare function destroy(resource: any): void;
/**
 * Keep an operation visible to close() until it settles.
 * @template T
 * @param {Set<Promise<T>>} pending
 * @param {Promise<T>} operation
 * @returns {Promise<T>}
 */
export declare function track<T>(pending: Set<Promise<T>>, operation: Promise<T>): Promise<T>;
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
 * @returns {Promise<{ value: T } | null>}  Null once `ms` passed with no answer.
 */
export declare function bounded<T>(promise: Promise<T>, ms?: number): Promise<{
    value: T;
} | null>;
/**
 * Run `fn` once `prev` has ended, however it ended: one after the other. `fn` is awaited as it starts, so when
 * it fails at once, as a write on a database that closed while it waited, the promise that rejects is the one the
 * caller already holds. Returned from a `then`, it would be rejected for a turn with nobody holding it, and Bare
 * reports that as uncaught when a stream is destroyed in that turn.
 *
 * @template T
 * @param {Promise<unknown> | null | undefined} prev
 * @param {() => Promise<T> | T} fn
 * @returns {Promise<T>}
 */
export declare function inTurn<T>(prev: Promise<unknown> | null | undefined, fn: () => Promise<T> | T): Promise<T>;
/**
 * Any number of notifications during a read require just one more read.
 * @param {() => Promise<void>} read
 */
export declare function coalesced(read: () => Promise<void>): () => Promise<void>;
/**
 * Run `fn` after the one queued under `id`, dropping the entry once the last one settles.
 *
 * @template T
 * @param {Map<string, Promise<unknown>>} turns
 * @param {string} id
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export declare function keyedTurn<T>(turns: Map<string, Promise<unknown>>, id: string, fn: () => Promise<T>): Promise<T>;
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
/**
 * Coalesce changes while reading or waiting for the consumer. A null result skips an update.
 * @template T
 * @param {(mark: () => void) => (() => void) | void} listen
 * @param {() => Promise<T | null>} step
 * @param {{ eager?: boolean }} [opts]
 * @returns {Readable<T>}
 */
export declare function follow<T>(listen: (mark: () => void) => (() => void) | void, step: () => Promise<T | null>, { eager }?: {
    eager?: boolean;
}): Readable<T>;
