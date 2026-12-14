import * as queries from '../lib/query.js';
export type Row = Record<string, unknown> & {
    id: string;
    index?: number;
};
/**
 * @typedef {Record<string, unknown> & { id: string, index?: number }} Row
 */
export declare function plan({ col, meta }: {
    col: any;
    meta: any;
}, query: any): {
    path: any;
    range: any;
    rest: any;
    countFrom: any;
} | {
    path: any;
    range: {
        gte?: undefined;
        lte?: undefined;
    };
    rest: any;
    sort?: undefined;
} | {
    path: string;
    range: {
        gte: {
            [k: string]: any;
        };
        lte: {
            [k: string]: any;
        };
    };
    rest: any;
    sort?: undefined;
} | {
    path: string;
    range: {
        gte: {
            index: any;
        };
        lte: {
            index: any;
        };
    };
    rest: any;
    sort?: undefined;
} | {
    path: any;
    range: {};
    rest: any;
    sort: typeof queries.byIndex;
};
/**
 * @param {object} view
 * @param {import('../lib/refs.js').Ref} ref
 * @param {string | import('./index.js').Query} [query]
 * @param {Map<string | symbol, { rows: ReturnType<typeof liveList> }>} [lists]
 * @returns {Promise<import('./index.js').SingleResult | import('./index.js').ListResult>}
 */
export declare function readRows(view: object, ref: import('../lib/refs.js').Ref, query?: string | import('./index.js').Query, lists?: Map<string | symbol, {
    rows: ReturnType<typeof liveList>;
}>): Promise<import('./index.js').SingleResult | import('./index.js').ListResult>;
export declare function watchRows(db: any, ref: any, query: any, lists: any): import("streamx").Readable<any>;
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
 * Keep unchanged rows stable within a watch, without sharing mutable rows between readers.
 * @returns {(rows: Row[]) => Row[]}
 */
export declare function snapshots(): (rows: Row[]) => Row[];
/**
 * @param {Row} a
 * @param {Row} b
 * @returns {number}  The order of two rows as a read gives them: by index, then by id as the view sorts ids.
 */
export declare function inOrder(a: Row, b: Row): number;
