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
