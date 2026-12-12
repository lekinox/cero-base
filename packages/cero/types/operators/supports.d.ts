export type Ref = import('../lib/types.js').Ref;
/**
 * @typedef {import('../lib/types.js').Ref} Ref
 */
/**
 * Whether a handle has turned on a collection, a single or an action, or a field of one with
 * `field`. What a release holds back with `t.later` turns on once the handle's `status.version`
 * reaches the release that brought it; until then a write naming it fails with `UNSUPPORTED`.
 *
 * @param {Ref} ref  A ref of the root or of an open handle (`room.notes`).
 * @param {string} [field]
 * @returns {Promise<boolean>}
 */
export declare function supports({ name, store, type }: Ref, field?: string): Promise<boolean>;
