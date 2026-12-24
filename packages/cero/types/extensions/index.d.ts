import { pulse } from './pulse.js';
import { calls } from './calls.js';
import { t } from '../lib/spec.js';
export type Ref = import('../lib/types.js').Ref;
export type Context = import('../lib/types.js').Context;
export type Row = import('../lib/types.js').Row;
export type SingleResult = import('../lib/types.js').SingleResult;
export type ListResult = import('../lib/types.js').ListResult;
export type HookContext = import('../lib/types.js').HookContext;
export type Line = import('../calls/line.js').Line;
export type Cleanup = void | (() => void | Promise<void>) | {
    close: () => void | Promise<void>;
};
export type Start = (ctx: Context) => Cleanup | Promise<Cleanup>;
export type Extension = {
    name?: string;
    /**
     * Refs to add, or `t.extend` on a builtin, nested by handle type like the app schema; a function gets the app's handle types and returns them.
     */
    schema?: Record<string, object> | ((types: string[]) => Record<string, object>);
    /**
     * Runs once for the identity. Its cleanup runs on close.
     */
    setup?: Start;
    /**
     * Runs for each handle. Its cleanup runs when the handle closes.
     */
    open?: Start;
};
/**
 * @typedef {import('../lib/types.js').Ref} Ref
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {import('../lib/types.js').Row} Row
 * @typedef {import('../lib/types.js').SingleResult} SingleResult
 * @typedef {import('../lib/types.js').ListResult} ListResult
 * @typedef {import('../lib/types.js').HookContext} HookContext
 * @typedef {import('../calls/line.js').Line} Line
 * @typedef {void | (() => void | Promise<void>) | { close: () => void | Promise<void> }} Cleanup
 * @typedef {(ctx: Context) => Cleanup | Promise<Cleanup>} Start
 * @typedef {object} Extension
 * @property {string} [name]
 * @property {Record<string, object> | ((types: string[]) => Record<string, object>)} [schema]  Refs to add, or `t.extend` on a builtin, nested by handle type like the app schema; a function gets the app's handle types and returns them.
 * @property {Start} [setup] Runs once for the identity. Its cleanup runs on close.
 * @property {Start} [open] Runs for each handle. Its cleanup runs when the handle closes.
 */
declare const bundled: Extension[];
/**
 * Mirror the profile to memberships, or room profiles to the list of handles.
 * @param {'profile' | 'handles'} target
 * @param {{ fields?: Record<string, object> }} [opts]
 * @returns {Extension}
 */
declare function sync(target: 'profile' | 'handles', opts?: {
    fields?: Record<string, object>;
}): Extension;
/**
 * The list given, else the list the spec carries, else the bundled two. A bare function is `{ setup }`.
 *
 * @param {import('../lib/spec.js').Spec | null} spec
 * @param {Array<Extension | Extension['setup']>} [given]
 * @returns {Extension[]}
 */
declare function extensionsOf(spec: import('../lib/spec.js').Spec | null, given?: Array<Extension | Extension['setup']>): Extension[];
declare const cero: {
    get: typeof import("../operators/crud.js").get;
    watch: typeof import("../operators/crud.js").watch;
    put: (ref: import("../operators/crud.js").Ref, row: import("../operators/crud.js").Row, opts?: object) => Promise<import("../operators/crud.js").SingleResult>;
    set: (ref: import("../operators/crud.js").Ref, row: import("../operators/crud.js").Row, opts?: {
        upsert?: boolean;
    }) => Promise<import("../operators/crud.js").SingleResult>;
    del: typeof import("../operators/crud.js").del;
    call: (ref: import("../operators/crud.js").Ref, data?: import("../operators/crud.js").Row, opts?: object) => Promise<void>;
    download: typeof import("../operators/crud.js").download;
    tx: typeof import("../operators/tx.js").tx;
    supports: typeof import("../operators/supports.js").supports;
    hook: typeof import("../operators/hooks.js").hook;
    open: typeof import("../operators/context.js").open;
    close: typeof import("../operators/context.js").close;
    suspend: typeof import("../operators/context.js").suspend;
    resume: typeof import("../operators/context.js").resume;
    activate: typeof import("../operators/context.js").activate;
    discover: typeof import("../operators/context.js").discover;
    invite: typeof import("../operators/invite.js").invite;
    accept: typeof import("../operators/invite.js").accept;
    decline: typeof import("../operators/invite.js").decline;
    revoke: typeof import("../operators/invite.js").revoke;
    cancel: typeof import("../operators/invite.js").cancel;
    leave: typeof import("../operators/leave.js").leave;
    rotate: typeof import("../operators/context.js").rotate;
    reveal: typeof import("../operators/context.js").reveal;
    send: (ctx: import("../operators/mail.js").Context, to: string, value: unknown, opts?: {
        keep?: boolean;
    }) => Promise<void>;
    receive: typeof import("../operators/mail.js").receive;
    calls: {
        dial: typeof import("../operators/calls.js").dial;
        decline: typeof import("../operators/calls.js").decline;
        end: (line: import("../operators/calls.js").Line) => Promise<void>;
        leave: (line: import("../operators/calls.js").Line) => Promise<void>;
        mute: typeof import("../operators/calls.js").mute;
        share: typeof import("../operators/calls.js").share;
    };
    STATUS: Readonly<{
        CONNECTING: 0;
        CONNECTED: 1;
        RECONNECTING: 2;
        RINGING: 3;
        ANSWERED: 4;
        ENDED: 5;
        MISSED: 6;
        ASKING: 7;
        ADMITTED: 8;
        JOINING: 9;
        IN: 10;
        LEAVING: 11;
        LEFT: 12;
        REMOVED: 13;
        DENIED: 14;
        EXPIRED: 15;
        CANCELLED: 16;
        OFF: 17;
        ON: 18;
        WAITING: 19;
        STARTING: 20;
        UNAUTHORIZED: 21;
        UNSUPPORTED: 22;
    }>;
    LOGS: Readonly<{
        INFO: "info";
        WARN: "warn";
        ERROR: "error";
        CRITICAL: "critical";
    }>;
    SETUP: Readonly<{
        READY: "ready";
        RECOVERING: "recovering";
        LINKING: "linking";
    }>;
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
};
export * from '../operators/shared.js';
export { operatorsOf } from '../operators/routed.js';
export { bundled, extensionsOf, sync, pulse, calls, t, cero };
