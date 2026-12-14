export declare const BESPOKE: Set<string>;
export type Entry = {
    key: Uint8Array;
    length: number;
    value: Uint8Array;
    timestamp: number;
};
export type Applied = {
    landed: Entry[];
    ops: Array<{
        name: string;
        value: unknown;
    }>;
    changed: boolean;
    vouched: {
        key: Uint8Array;
        length: number;
    } | null;
    version: number | null;
};
export type Dispatcher = {
    encode: (route: string, value: unknown, stamp: number) => Uint8Array;
    cut: (route: string, value: Record<string, unknown>, stamp: number) => Record<string, unknown>;
    dispatch: (value: Uint8Array, ctx: object) => Promise<void>;
    role: (view: object, writer: Uint8Array, writerId?: string) => Promise<string | null>;
    stands: (view: object, chain: Uint8Array[], telling?: {
        removed?: Uint8Array;
        standing?: Uint8Array;
    }) => Promise<boolean>;
    version: (view: object) => Promise<number>;
    built: (view: object) => Promise<Array<number | null> | null>;
    apply: (nodes: Entry[], view: object, host: object) => Promise<Applied>;
};
/**
 * @typedef {{ key: Uint8Array, length: number, value: Uint8Array, timestamp: number }} Entry
 * @typedef {object} Applied
 * @property {Entry[]} landed
 * @property {Array<{ name: string, value: unknown }>} ops
 * @property {boolean} changed
 * @property {{ key: Uint8Array, length: number } | null} vouched
 * @property {number | null} version
 *
 * @typedef {object} Dispatcher
 * @property {(route: string, value: unknown, stamp: number) => Uint8Array} encode
 * @property {(route: string, value: Record<string, unknown>, stamp: number) => Record<string, unknown>} cut
 * @property {(value: Uint8Array, ctx: object) => Promise<void>} dispatch
 * @property {(view: object, writer: Uint8Array, writerId?: string) => Promise<string | null>} role
 * @property {(view: object, chain: Uint8Array[], telling?: { removed?: Uint8Array, standing?: Uint8Array }) => Promise<boolean>} stands
 * @property {(view: object) => Promise<number>} version
 * @property {(view: object) => Promise<Array<number | null> | null>} built
 * @property {(nodes: Entry[], view: object, host: object) => Promise<Applied>} apply
 */
/**
 * @param {import('./index.js').Database} db
 * @returns {Dispatcher}
 */
export declare function makeDispatcher(db: import('./index.js').Database): Dispatcher;
