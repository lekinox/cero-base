export declare const contract: {
    version: number;
};
export declare const defs: {
    main: {
        members: {
            type: string;
        };
        devices: {
            type: string;
        };
        invites: {
            type: string;
        };
        handles: {
            type: string;
            indexes: {
                state: string[];
                type: string[];
            };
        };
        files: {
            type: string;
        };
        requests: {
            type: string;
        };
    };
    local: {
        master: {
            type: string;
            kind: string;
        };
        device: {
            type: string;
            kind: string;
        };
        keypair: {
            type: string;
            kind: string;
        };
        'handle-keypairs': {
            type: string;
        };
        joins: {
            type: string;
        };
        inbox: {
            type: string;
        };
        outbox: {
            type: string;
        };
        environment: {
            type: string;
            kind: string;
        };
        serving: {
            type: string;
        };
        topics: {
            type: string;
        };
        told: {
            type: string;
            kind: string;
        };
        asks: {
            type: string;
        };
    };
};
export declare const base: {
    name: string;
    type: string;
    required: boolean;
}[];
export type RefInfo = import('../lib/spec.js').RefInfo;
export type FieldType = {
    prim: string;
    required?: boolean;
    array?: boolean;
    struct?: boolean;
};
export type Column = {
    name: string;
    type: string;
    required: boolean;
    array?: boolean;
};
/**
 * @typedef {import('../lib/spec.js').RefInfo} RefInfo
 * @typedef {{ prim: string, required?: boolean, array?: boolean, struct?: boolean }} FieldType  A `t` field, or with `struct` another type of the namespace.
 * @typedef {{ name: string, type: string, required: boolean, array?: boolean }} Column
 */
/**
 * @param {string} ns
 * @param {boolean} root
 * @returns {Record<string, RefInfo>}
 */
export declare function live(ns: string, root: boolean): Record<string, RefInfo>;
/**
 * @param {Record<string, FieldType>} map
 * @param {string} [ns]  The namespace of a `struct` field's type.
 * @returns {Column[]}
 */
export declare function fields(map: Record<string, FieldType>, ns?: string): Column[];
/**
 * @param {'main' | 'local' | 'rpc'} scope
 * @param {Record<string, Record<string, FieldType>>} [extend]
 * @param {string} [ns]
 * @returns {Array<{ name: string, compact: boolean, fields: Column[] }>}
 */
export declare function types(scope: 'main' | 'local' | 'rpc', extend?: Record<string, Record<string, FieldType>>, ns?: string): Array<{
    name: string;
    compact: boolean;
    fields: Column[];
}>;
/**
 * @param {string} ns
 * @param {'main' | 'local'} scope
 * @returns {Record<string, RefInfo & { path: string[] }>}
 */
export declare function refs(ns: string, scope: 'main' | 'local'): Record<string, RefInfo & {
    path: string[];
}>;
/**
 * Add `fields` to a ref: file ones resolve on read, required ones the RPC client fills on a set.
 *
 * @param {RefInfo} ref
 * @param {Record<string, FieldType>} fields
 * @returns {RefInfo}
 */
export declare function declare(ref: RefInfo, fields: Record<string, FieldType>): RefInfo;
/**
 * @param {string} ns
 * @param {'main' | 'local'} scope
 * @returns {Array<{ name: string, schema: string, key: string[] }>}
 */
export declare function collections(ns: string, scope: 'main' | 'local'): Array<{
    name: string;
    schema: string;
    key: string[];
}>;
/**
 * @param {string} ns
 * @returns {Array<{ name: string, schema: string, key: string[] }>}
 */
export declare function added(ns: string): Array<{
    name: string;
    schema: string;
    key: string[];
}>;
/**
 * @param {string} ns
 * @param {'main' | 'local'} scope
 * @returns {Array<{ name: string, collection: string, key: string[] }>}
 */
export declare function indexes(ns: string, scope: 'main' | 'local'): Array<{
    name: string;
    collection: string;
    key: string[];
}>;
/**
 * @param {string} ns
 * @returns {Array<{ name: string, requestType: string }>}
 */
export declare function dispatches(ns: string): Array<{
    name: string;
    requestType: string;
}>;
/**
 * @param {string} ns
 * @returns {Array<{ name: string, requestType: string }>}
 */
export declare function appended(ns: string): Array<{
    name: string;
    requestType: string;
}>;
/**
 * The names Cero takes in a scope, which an app ref would shadow: its refs and collections, its
 * types and its routes.
 *
 * @param {string} ns
 * @param {'main' | 'local'} scope
 * @param {boolean} root
 * @returns {{ refs: Set<string>, types: Set<string>, routes: Set<string> }}
 */
export declare function reserved(ns: string, scope: 'main' | 'local', root: boolean): {
    refs: Set<string>;
    types: Set<string>;
    routes: Set<string>;
};
/**
 * @param {string} ns
 * @returns {Array<{ name: string, request: { name: string }, response: { name: string, stream?: boolean } }>}
 */
export declare function commands(ns: string): Array<{
    name: string;
    request: {
        name: string;
    };
    response: {
        name: string;
        stream?: boolean;
    };
}>;
