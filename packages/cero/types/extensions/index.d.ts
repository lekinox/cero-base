import { t, schema } from '../lib/spec.js';
import * as operators from '../lib/operators.js';
export * from './profile-sync.js';
export * from './handle-sync.js';
export * from './pulse.js';
export { calls } from './calls.js';
export { t, schema };
export * from '../lib/operators.js';
export declare const cero: {
    put(ref: operators.Ref, row: operators.Row): Promise<operators.SingleResult>;
    set(ref: operators.Ref, row: operators.Row, opts?: {
        upsert?: boolean;
    }): Promise<operators.SingleResult | null>;
    del(ref: operators.Ref, id?: string): Promise<void>;
    call(ref: operators.Ref, d?: operators.Row): Promise<void>;
    before(ref: operators.Ref, fn: (ctx: operators.HookContext) => unknown, opts?: {
        signal?: AbortSignal;
    }): () => void;
    after(ref: operators.Ref, fn: (ctx: operators.HookContext) => unknown, opts?: {
        signal?: AbortSignal;
    }): () => void;
    get(ref: operators.Ref, q?: string | Record<string, unknown>): Promise<operators.SingleResult | operators.ListResult>;
    supports(ref: operators.Ref, field?: string): Promise<boolean>;
    watch(ref: operators.Ref, query?: string | (Record<string, unknown> & {
        changes?: boolean;
    }), opts?: {
        signal?: AbortSignal;
    }): import('streamx').Readable;
    open(ref: operators.Ref, arg?: string | {
        invite?: string;
        id?: string;
        name?: string;
    } | undefined): Promise<operators.Context>;
    invite(ctx: operators.Context, opts?: import("@cero-base/core").InviteOpts & {
        from?: operators.Context;
    }): Promise<string>;
    revoke(ctx: operators.Context, code: string): Promise<boolean>;
    rotate(ctx: operators.Context): Promise<{
        epoch: number;
    }>;
    tx<T>(ctx: operators.Context, fn: (tx: operators.Context) => Promise<T>): Promise<T>;
    accept(ctx: operators.Context, request: {
        id: string;
    }, { role }?: {
        role?: string;
    }): Promise<void>;
    deny(ctx: operators.Context, request: {
        id: string;
    }, reason?: string): Promise<void>;
    removed(ctx: operators.Context, id: string): Promise<'removed' | 'left' | null>;
    leave(ctx: operators.Context): Promise<void>;
    close(ctx: operators.Context | operators.Line): Promise<void>;
    dial(room: operators.Context, opts?: {
        to?: string[];
        stream?: MediaStream;
    }): Promise<operators.Line>;
    share(target: operators.Line | operators.Ref, stream: MediaStream): Promise<void>;
    unshare(target: operators.Line | operators.Ref): Promise<void>;
    end(line: operators.Line): Promise<void>;
    mute(lane: operators.Ref): Promise<void>;
    unmute(lane: operators.Ref): Promise<void>;
    cancel(me: operators.Context, code: string): Promise<boolean>;
    suspend(me: operators.Context): Promise<void>;
    resume(me: operators.Context): Promise<void>;
    activate(ctx: operators.Context): Promise<void>;
    deactivate(ctx: operators.Context): Promise<void>;
    receive(me: operators.Context, payload: Uint8Array): Promise<{
        id: string;
        type: string;
        name: string | null;
        newer: boolean;
        ref: string | null;
        row: object | null;
    } | null>;
    send(me: operators.Context, address: string, data: unknown, opts?: {
        keep?: boolean;
    }): Promise<void>;
    inbox(me: operators.Context, secret: Uint8Array, fn: (data: unknown, mail: {
        id: string;
        from: string;
        device: string;
    }) => unknown, opts?: {
        keep?: boolean;
    }): () => Promise<void>;
    phrase(me: operators.Context): Promise<string>;
    nearby(ctx: operators.Context, on: boolean, opts?: {
        topic?: string;
    }): Promise<void>;
    t: {
        string: import("@cero-base/core").Prim;
        uint: import("@cero-base/core").Prim;
        int: import("@cero-base/core").Prim;
        bool: import("@cero-base/core").Prim;
        bytes: import("@cero-base/core").Prim;
        json: import("@cero-base/core").Prim;
        fixed32: import("@cero-base/core").Prim;
        fixed64: import("@cero-base/core").Prim;
        file: import("@cero-base/core").Prim;
        required: (marker: import("@cero-base/core").Prim) => import("@cero-base/core").Prim;
        later: <T extends import("@cero-base/core").Prim | import("@cero-base/core").TypeDef>(def: T) => T;
        single(fields: Record<string, import("@cero-base/core").Prim>, opts?: {
            push?: boolean;
        }): import("@cero-base/core").TypeDef;
        collection(fields: Record<string, import("@cero-base/core").Prim>, opts?: {
            indexes?: Record<string, string[]>;
            own?: boolean;
            push?: boolean;
        }): import("@cero-base/core").TypeDef;
        action(fields: Record<string, import("@cero-base/core").Prim>, opts?: {
            push?: boolean;
        }): import("@cero-base/core").TypeDef;
        extend(fields: Record<string, import("@cero-base/core").Prim>): {
            kind: 'extend';
            fields: Record<string, import("@cero-base/core").Prim>;
        };
    };
    schema: typeof schema;
};
export type Extension = {
    name?: string;
    /**
     * Refs to add, or `t.extend` on a builtin, nested by handle type like the app schema; a function gets the app's handle types and returns them.
     */
    schema?: Record<string, object> | ((types: string[]) => Record<string, object>);
    /**
     * Runs before the root opens; a returned function runs on close.
     */
    setup?: (me: import('../handle/index.js').Context) => void | (() => void) | Promise<void | (() => void)>;
};
/**
 * @typedef {object} Extension
 * @property {string} [name]
 * @property {Record<string, object> | ((types: string[]) => Record<string, object>)} [schema]  Refs to add, or `t.extend` on a builtin, nested by handle type like the app schema; a function gets the app's handle types and returns them.
 * @property {(me: import('../handle/index.js').Context) => void | (() => void) | Promise<void | (() => void)>} [setup]  Runs before the root opens; a returned function runs on close.
 */
/** The two every app gets unless its build names a list. */
export declare const bundled: Extension[];
/**
 * The override, else the list the spec carries, else the bundled two. A bare function is `{ setup }`.
 *
 * @param {import('../lib/spec.js').Spec | null} spec
 * @param {Array<Extension | Extension['setup']>} [override]
 * @returns {Extension[]}
 */
export declare function extensionsOf(spec: import('../lib/spec.js').Spec | null, override?: Array<Extension | Extension['setup']>): Extension[];
