import { Readable } from 'streamx';
export type Row = Record<string, unknown> & {
    id: string;
    index?: number;
};
/**
 * @typedef {Record<string, unknown> & { id: string, index?: number }} Row
 */
/**
 * The order a collection reads in: by `index`. Sorting is stable, so rows with one index stay as the view
 * holds them, by id.
 *
 * @param {Row} a
 * @param {Row} b
 * @returns {number}
 */
export declare function byIndex(a: Row, b: Row): number;
/**
 * @param {{ diff: (col: string, opts: { from?: { key: Uint8Array, length: number } }) => AsyncIterable<{ left: Row | null, right: Row | null }> & { destroy: () => void } }} snapshot
 * @param {string} col
 * @param {{ key: Uint8Array, length: number } | null} from
 * @param {((row: Row) => boolean) | null} matches  Only pairs with a side it accepts, that side alone.
 * @param {boolean} boundRead  Bound the read, as for a point this device may never have applied.
 * @returns {Promise<Array<{ prev: Row | null, next: Row | null }> | null>}
 */
export declare function diffRows(snapshot: {
    diff: (col: string, opts: {
        from?: {
            key: Uint8Array;
            length: number;
        };
    }) => AsyncIterable<{
        left: Row | null;
        right: Row | null;
    }> & {
        destroy: () => void;
    };
}, col: string, from: {
    key: Uint8Array;
    length: number;
} | null, matches: ((row: Row) => boolean) | null, boundRead: boolean): Promise<Array<{
    prev: Row | null;
    next: Row | null;
}> | null>;
/**
 * A stream fed by a collection as it changes. `step` runs once at the start and once after every touch, one run
 * at a time, and what it answers is pushed unless it is null. Touches during a run, or while the reader is
 * behind, fold into the next run.
 *
 * @template T
 * @param {(mark: () => void) => () => void} listen  Calls `mark` on every touch; answers how to stop.
 * @param {() => Promise<T | null>} step
 * @returns {Readable}
 */
export declare function follow<T>(listen: (mark: () => void) => () => void, step: () => Promise<T | null>): Readable;
/**
 * The rows of a collection a query keeps, in order, held as the view moves: the first read takes every row, each
 * one after takes only the rows that changed since, so a read costs what changed and not what the collection
 * holds. A view that was replaced is read whole again. Reads run one at a time, so many readers share one list.
 *
 * @param {string} col
 * @param {Record<string, unknown> | null} where  The query's conditions, without `reverse` and `limit`.
 * @returns {(view: object) => Promise<{ rows: Row[], version: number }>}  The rows, owned by the list: copy
 *   them in the same turn, before handing them on. `version` rises when what the query keeps has changed.
 */
export declare function liveList(col: string, where: Record<string, unknown> | null): (view: object) => Promise<{
    rows: Row[];
    version: number;
}>;
/**
 * A copy of a row for a caller to keep and change: the row a list holds stays as the view gave it. Bytes are
 * not copied, as a read from the view hands them.
 *
 * @template T
 * @param {T} value
 * @returns {T}
 */
export declare function owned<T>(value: T): T;
