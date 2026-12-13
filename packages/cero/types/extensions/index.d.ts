import { profileSync, handleSync } from './sync.js';
import { pulse } from './pulse.js';
import { calls } from './calls.js';
import { t, schema } from '../lib/spec.js';
import * as operators from '../operators/shared.js';
export type Ref = import('../lib/types.js').Ref;
export type Context = import('../lib/types.js').Context;
export type Row = import('../lib/types.js').Row;
export type SingleResult = import('../lib/types.js').SingleResult;
export type ListResult = import('../lib/types.js').ListResult;
export type HookContext = import('../lib/types.js').HookContext;
export type Line = import('../calls/line.js').Line;
export type Extension = {
    name?: string;
    /**
     * Refs to add, or `t.extend` on a builtin, nested by handle type like the app schema; a function gets the app's handle types and returns them.
     */
    schema?: Record<string, object> | ((types: string[]) => Record<string, object>);
    /**
     * Runs before you open; a returned function runs on close.
     */
    setup?: (me: import('../lib/types.js').Context) => void | (() => void) | Promise<void | (() => void)>;
    /**
     * Runs for each handle as it opens here; a returned function runs as it closes.
     */
    open?: (ctx: import('../lib/types.js').Context) => void | (() => void);
};
/**
 * @typedef {import('../lib/types.js').Ref} Ref
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {import('../lib/types.js').Row} Row
 * @typedef {import('../lib/types.js').SingleResult} SingleResult
 * @typedef {import('../lib/types.js').ListResult} ListResult
 * @typedef {import('../lib/types.js').HookContext} HookContext
 * @typedef {import('../calls/line.js').Line} Line
 */
/**
 * @typedef {object} Extension
 * @property {string} [name]
 * @property {Record<string, object> | ((types: string[]) => Record<string, object>)} [schema]  Refs to add, or `t.extend` on a builtin, nested by handle type like the app schema; a function gets the app's handle types and returns them.
 * @property {(me: import('../lib/types.js').Context) => void | (() => void) | Promise<void | (() => void)>} [setup]  Runs before you open; a returned function runs on close.
 * @property {(ctx: import('../lib/types.js').Context) => void | (() => void)} [open]  Runs for each handle as it opens here; a returned function runs as it closes.
 */
declare const bundled: Extension[];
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
    put: typeof import("../operators/crud.js").put;
    set: typeof import("../operators/crud.js").set;
    del: typeof import("../operators/crud.js").del;
    call: typeof import("../operators/crud.js").call;
    tx: typeof import("../operators/tx.js").tx;
    supports: typeof import("../operators/supports.js").supports;
    before: typeof import("../operators/hooks.js").before;
    after: typeof import("../operators/hooks.js").after;
    open: typeof import("../operators/open.js").open;
    close: typeof import("../operators/close.js").close;
    suspend: typeof import("../operators/suspend.js").suspend;
    resume: typeof import("../operators/resume.js").resume;
    activate: typeof import("../operators/activate.js").activate;
    nearby: typeof import("../operators/nearby.js").nearby;
    invite: typeof import("../operators/invite.js").invite;
    accept: typeof import("../operators/accept.js").accept;
    deny: typeof import("../operators/deny.js").deny;
    revoke: typeof import("../operators/revoke.js").revoke;
    cancel: typeof import("../operators/cancel.js").cancel;
    leave: typeof import("../operators/leave.js").leave;
    rotate: typeof import("../operators/rotate.js").rotate;
    phrase: typeof import("../operators/phrase.js").phrase;
    receive: typeof import("../operators/receive.js").receive;
    isRemoved: typeof import("../operators/is-removed.js").isRemoved;
    send: typeof import("../operators/mail.js").send;
    inbox: typeof import("../operators/mail.js").inbox;
    dial: typeof import("../operators/calls.js").dial;
    end: typeof operators.end;
    share: typeof operators.share;
    unshare: typeof operators.unshare;
    mute: typeof operators.mute;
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
export * from '../operators/shared.js';
export { bundled, extensionsOf, profileSync, handleSync, pulse, calls, t, schema, cero };
