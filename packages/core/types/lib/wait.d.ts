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
