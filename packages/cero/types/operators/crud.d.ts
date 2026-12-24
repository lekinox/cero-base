export type ListResult = import('../lib/types.js').ListResult;
export type Ref = import('../lib/types.js').Ref;
export type Row = import('../lib/types.js').Row;
export type Query = import('../lib/types.js').Query;
export type SingleResult = import('../lib/types.js').SingleResult;
/**
 * @typedef {import('../lib/types.js').ListResult} ListResult
 * @typedef {import('../lib/types.js').Ref} Ref
 * @typedef {import('../lib/types.js').Row} Row
 * @typedef {import('../lib/types.js').Query} Query
 * @typedef {import('../lib/types.js').SingleResult} SingleResult
 */
/**
 * Read from `ref`. For data refs, dispatches to the underlying store.
 *
 * @param {Ref} ref
 * @param {string | Query} [query]
 * @returns {Promise<SingleResult | ListResult>}
 */
declare function get(ref: Ref, query?: string | Query): Promise<SingleResult | ListResult>;
/**
 * Read a ref as it changes. Each item is what `get(ref, query)` returns now; a slow reader gets
 * only the newest. With `changes: true` in the query each item also carries `changes`, the
 * `{ prev, next }` rows that changed since the item before, so a slow reader gets fewer items,
 * never fewer changes, and `reset`, set on the first item, whose changes list every row with
 * `prev: null`.
 *
 * @param {Ref} ref
 * @param {string | Query & { changes?: boolean }} [query]
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {import('streamx').Readable}
 */
declare function watch(ref: Ref, query?: string | (Query & {
    changes?: boolean;
}), { signal }?: {
    signal?: AbortSignal;
}): import('streamx').Readable;
/**
 * Insert (or overwrite by id) a row on `ref`.
 *
 * @param {Ref} ref
 * @param {Row} row
 * @param {object} [opts]
 * @returns {Promise<SingleResult>}
 */
declare const put: (ref: Ref, row: Row, opts?: object) => Promise<SingleResult>;
/**
 * Upsert a row on `ref` — merges with the existing row and preserves `createdAt`.
 *
 * @param {Ref} ref
 * @param {Row} row
 * @param {{ upsert?: boolean }} [opts]
 * @returns {Promise<SingleResult>}
 */
declare const set: (ref: Ref, row: Row, opts?: {
    upsert?: boolean;
}) => Promise<SingleResult>;
/**
 * Delete a row by id (collection refs), or wipe the row (single refs).
 *
 * @param {Ref} ref
 * @param {string} [id]
 * @returns {Promise<void>}
 */
declare function del(ref: Ref, id?: string): Promise<void>;
/**
 * Invoke an `action`-kind ref (a custom mutation declared in the schema).
 *
 * @param {Ref} ref
 * @param {Row} [data]
 * @param {object} [opts]
 * @returns {Promise<void>}
 */
declare const call: (ref: Ref, data?: Row, opts?: object) => Promise<void>;
/**
 * Bring every part of a file to this device, from the members who hold it. Gives the file once
 * all of it is here, at once if it already is; TIMEOUT when no device reachable gives the next part.
 *
 * @param {Ref} ref                       The `files` the file is in.
 * @param {string | { id: string }} file  The file, or its id.
 * @returns {Promise<SingleResult>}
 */
declare function download(ref: Ref, file: string | {
    id: string;
}): Promise<SingleResult>;
export { get, watch, put, set, del, call, download };
