/**
 * Re-export of the schema DSL (`t`) from `@cero-base/core/schema`,
 * so cero apps can describe their tables without pulling in the core package directly.
 */
export { t } from '@cero-base/core/schema';
export type RefInfo = {
    kind?: 'single' | 'collection' | 'action' | 'handle';
    schema?: string;
    /**
     * The handle type a `handle` ref opens.
     */
    type?: string;
    /**
     * A shared collection whose writers are recorded at apply.
     */
    authored?: boolean;
    /**
     * A builtin: members, devices, files and the like.
     */
    internal?: boolean;
    /**
     * Computed on the device, never stored: status, nearby, logs, topics.
     */
    live?: boolean;
    /**
     * The declared fields, in schema order.
     */
    fields?: string[];
    /**
     * The required fields and their types.
     */
    required?: Record<string, string>;
    /**
     * The fields holding file ids.
     */
    files?: string[];
    verb?: string;
    /**
     * Whether a write to this ref pushes a notification.
     */
    push?: boolean;
    /**
     * The contract that brought it, 0 for one the spec had when its history began.
     */
    since?: number;
};
export type SpecMeta = {
    /**
     * Identifies the spec shared by a UI and its worker.
     */
    signature?: string;
    /**
     * App functions available to the UI.
     */
    operators?: string[];
    ns?: string;
    /**
     * The handle type, on a handle's spec.
     */
    type?: string;
    version?: number;
    /**
     * What a write means to Cero, raised by a release that changes it.
     */
    rules?: number;
    /**
     * The contract the spec's history begins at.
     */
    start?: number;
    /**
     * The contract this build asks databases to use.
     */
    target?: number;
    /**
     * The contract that brought each route, and each field of each stored type, by full name.
     */
    since?: {
        routes: Record<string, number>;
        types: Record<string, Record<string, number>>;
    };
    /**
     * The schema version to encode with as of each contract.
     */
    encoding?: Record<string, number>;
    refs: Record<string, RefInfo>;
    local?: {
        refs: Record<string, RefInfo>;
    };
    handles?: Record<string, SpecMeta>;
};
export type Operators = Record<string, (ctx: import('./types.js').Context, ...args: any[]) => any>;
export type Spec = import('@cero-base/core/rpc').Spec & {
    meta: SpecMeta;
    database?: object;
    dispatch?: object;
    local?: {
        database: object;
        schema: object;
        meta: SpecMeta;
        codec?: import('@cero-base/core/rpc').Codec;
    };
    extensions?: import('../extensions/index.js').Extension[] | null;
    operators?: Operators;
    handles?: Record<string, Spec>;
};
export type Row = import('@cero-base/core/database').Row;
/**
 * @typedef {object} RefInfo  One entry of a spec's `meta.refs`.
 * @property {'single' | 'collection' | 'action' | 'handle'} [kind]
 * @property {string} [schema]
 * @property {string} [type]      The handle type a `handle` ref opens.
 * @property {boolean} [authored] A shared collection whose writers are recorded at apply.
 * @property {boolean} [internal] A builtin: members, devices, files and the like.
 * @property {boolean} [live]     Computed on the device, never stored: status, nearby, logs, topics.
 * @property {string[]} [fields]  The declared fields, in schema order.
 * @property {Record<string, string>} [required]  The required fields and their types.
 * @property {string[]} [files]   The fields holding file ids.
 * @property {string} [verb]
 * @property {boolean} [push]    Whether a write to this ref pushes a notification.
 * @property {number} [since]     The contract that brought it, 0 for one the spec had when its history began.
 *
 * @typedef {object} SpecMeta
 * @property {string} [signature] Identifies the spec shared by a UI and its worker.
 * @property {string[]} [operators] App functions available to the UI.
 * @property {string} [ns]
 * @property {string} [type]     The handle type, on a handle's spec.
 * @property {number} [version]
 * @property {number} [rules]    What a write means to Cero, raised by a release that changes it.
 * @property {number} [start]    The contract the spec's history begins at.
 * @property {number} [target]   The contract this build asks databases to use.
 * @property {{ routes: Record<string, number>, types: Record<string, Record<string, number>> }} [since]  The contract that brought each route, and each field of each stored type, by full name.
 * @property {Record<string, number>} [encoding]  The schema version to encode with as of each contract.
 * @property {Record<string, RefInfo>} refs
 * @property {{ refs: Record<string, RefInfo> }} [local]
 * @property {Record<string, SpecMeta>} [handles]
 *
 * @typedef {Record<string, (ctx: import('./types.js').Context, ...args: any[]) => any>} Operators
 * @typedef {import('@cero-base/core/rpc').Spec & {
 *   meta: SpecMeta,
 *   database?: object,
 *   dispatch?: object,
 *   local?: { database: object, schema: object, meta: SpecMeta, codec?: import('@cero-base/core/rpc').Codec },
 *   extensions?: import('../extensions/index.js').Extension[] | null,
 *   operators?: Operators,
 *   handles?: Record<string, Spec>
 * }} Spec  What `build` writes and `cero()` opens.
 *
 * @typedef {import('@cero-base/core/database').Row} Row
 */
export declare function operatorNames(operators: any): string[];
export declare function bindOperators(spec: any, operators?: any): any;
export declare function checkSpec(spec: any): void;
