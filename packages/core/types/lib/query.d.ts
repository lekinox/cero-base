/** A stable sort preserves key order for ties. @param {{ index?: number }} a @param {{ index?: number }} b */
export declare function byIndex(a: {
    index?: number;
}, b: {
    index?: number;
}): number;
/**
 * Whether every term is a substring of a searched field.
 *
 * @param {Record<string, unknown>} row
 * @param {string} term
 * @param {string[]} [fields]
 * @returns {boolean}
 */
export declare function searchHit(row: Record<string, unknown>, term: string, fields?: string[]): boolean;
/**
 * A watch reuses the predicate on its initial rows and both sides of every later change.
 *
 * @param {Record<string, unknown> | null} [query]
 * @returns {((row: Record<string, unknown>) => boolean) | null}
 */
export declare function matcher(query?: Record<string, unknown> | null): ((row: Record<string, unknown>) => boolean) | null;
export declare function equalFields(query: any): string[];
export declare function hasBounds(query: any): boolean;
export declare function idRange(query: any, filtered: any): {};
export declare function windowed(path: any, range: any, query: any, countFrom?: any): {
    path: any;
    range: any;
    rest: any;
    countFrom: any;
};
/** @param {Record<string, unknown>} query */
export declare function split({ reverse, limit, total, ...where }: Record<string, unknown>): {
    reverse: unknown;
    limit: unknown;
    total: unknown;
    where: {
        [x: string]: unknown;
    };
};
/** @param {{ col: string, where: Record<string, unknown> | null }} scan */
export declare function listKey({ col, where }: {
    col: string;
    where: Record<string, unknown> | null;
}): string | symbol;
/**
 * @param {import('hyperdb')} view
 * @param {{ path: string, range: Record<string, unknown>, rest: Record<string, unknown>, countFrom?: string, sort?: (a: object, b: object) => number }} plan
 * @returns {Promise<{ data: Record<string, unknown>[], total: number | null, size: number }>}
 */
export declare function readList(view: import('hyperdb'), { path, range, rest, countFrom, sort }: {
    path: string;
    range: Record<string, unknown>;
    rest: Record<string, unknown>;
    countFrom?: string;
    sort?: (a: object, b: object) => number;
}): Promise<{
    data: Record<string, unknown>[];
    total: number | null;
    size: number;
}>;
/**
 * Bytes may point into cached storage blocks, even in a newly decoded row.
 * @template T
 * @param {T} value
 * @returns {T}
 */
export declare function clone<T>(value: T): T;
/** @param {string | Record<string, unknown>} [query] @returns {boolean} */
export declare function byId(query?: string | Record<string, unknown>): boolean;
/**
 * Only a string asks for a single result. An equality on id still has a total and a page.
 *
 * @param {{ get: (col: string, key: { id: string }) => Promise<Record<string, unknown> | null> }} view
 * @param {string} col
 * @param {string | Record<string, unknown>} query
 * @param {number} [limit]
 */
export declare function readById(view: {
    get: (col: string, key: {
        id: string;
    }) => Promise<Record<string, unknown> | null>;
}, col: string, query: string | Record<string, unknown>, limit?: number): Promise<{
    data: Record<string, unknown>;
    total?: undefined;
    size?: undefined;
} | {
    data: Record<string, unknown>[];
    total: number;
    size: number;
}>;
/**
 * The in-memory query grammar over rows: equality on any non-reserved field,
 * id ranges, `search`, then `reverse` and `limit`.
 *
 * @template {Record<string, unknown>} T
 * @param {T[]} rows
 * @param {Record<string, unknown>} [query]
 * @returns {T[]}
 */
export declare function filter<T extends Record<string, unknown>>(rows: T[], query?: Record<string, unknown>): T[];
