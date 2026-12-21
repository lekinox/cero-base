import * as schemas from './schemas.js';
export declare const { contract }: typeof schemas;
export declare const DEFS: {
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
                status: string[];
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
        'pending-tasks': {
            type: string;
        };
        offers: {
            type: string;
        };
    };
};
export declare const BASE: Column[];
export declare const ACTORS: Column[];
export type RefInfo = import('../lib/spec.js').RefInfo;
export type FieldType = {
    prim: string;
    required?: boolean;
    array?: boolean;
};
export type Column = {
    name: string;
    type: string;
    required: boolean;
    array?: boolean;
};
/**
 * @param {Record<string, FieldType>} map
 * @returns {Column[]}
 */
export declare function fields(map: Record<string, FieldType>): Column[];
/**
 * @param {'main' | 'local' | 'rpc'} scope
 * @param {Record<string, Record<string, FieldType>>} [extend]
 * @returns {Array<{ name: string, compact: boolean, fields: Column[] }>}
 */
export declare function types(scope: 'main' | 'local' | 'rpc', extend?: Record<string, Record<string, FieldType>>): Array<{
    name: string;
    compact: boolean;
    fields: Column[];
}>;
/**
 * File fields resolve on read. Required fields are checked on write.
 *
 * @param {RefInfo} ref
 * @param {Record<string, FieldType>} fields
 */
export declare function declare(ref: RefInfo, fields: Record<string, FieldType>): void;
export declare function routes(ns: any, name: any, kind: any): any[];
export declare function indexes(ns: any, name: any, keys?: {}): {
    name: string;
    collection: string;
    key: any;
}[];
export declare function builtins(ns: any, scope: any, root: any, extend: any): {
    ns: any;
    scope: any;
    extend: any;
    refs: {};
    computed: Record<string, import("../lib/spec.js").RefInfo>;
    tables: any[];
    keys: any[];
    dispatches: any[];
    taken: {
        refs: Set<any>;
        types: Set<string>;
        routes: Set<any>;
    };
    builtins: {
        name: string;
        compact: boolean;
        fields: Column[];
    }[];
    types: any[];
    indexes: any[];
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
