import ReadyResource from 'ready-resource';
import { peek } from './session.js';
import * as rows from '../operators/crud.js';
import { onerror as report } from '../lib/log.js';
import { t } from '../lib/spec.js';
export type Spec = import('../lib/spec.js').Spec;
export type Context = import('../lib/types.js').Context;
export type Messaging = {
    subscribe: (topic: string) => Promise<void>;
    unsubscribe: (topic: string) => Promise<void>;
    on: (event: 'push', fn: (payload: Uint8Array) => void) => (() => void) | void;
};
export type WorkerError = Error & {
    level?: import('../lib/log.js').Level;
    code?: string;
    reason?: string;
    rule?: string;
    fatal?: boolean;
};
export type ClientOpts = Pick<import('../index.js').CeroOpts, 'phrase' | 'invite' | 'onpairing' | 'webrtc'> & {
    push?: Messaging;
    onerror?: (err: WorkerError) => void;
};
/**
 * @typedef {import('../lib/spec.js').Spec} Spec
 * @typedef {import('../lib/types.js').Context} Context
 */
/**
 * @typedef {object} Messaging  The platform's messaging service, as `cero` takes it for push.
 * @property {(topic: string) => Promise<void>} subscribe
 * @property {(topic: string) => Promise<void>} unsubscribe
 * @property {(event: 'push', fn: (payload: Uint8Array) => void) => (() => void) | void} on
 */
/**
 * @typedef {Error & { level?: import('../lib/log.js').Level, code?: string, reason?: string, rule?: string, fatal?: boolean }} WorkerError
 * @typedef {Pick<import('../index.js').CeroOpts, 'phrase' | 'invite' | 'onpairing' | 'webrtc'> & { push?: Messaging, onerror?: (err: WorkerError) => void }} ClientOpts
 */
declare class Client extends ReadyResource {
    peer: any;
    spec: any;
    rpc: any;
    onerror: typeof report;
    push: any;
    webrtc: any;
    how: {};
    me: any;
    lines: Map<any, any>;
    _unheard: any;
    _following: any;
    _unfollow: () => Promise<void>;
    constructor(ipc: any, spec: any, { onerror, push, webrtc, ...how }?: {
        onerror?: typeof report;
        push?: any;
        webrtc?: any;
    });
    _open(): Promise<void>;
    _identify({ id, deviceId, deviceName }: {
        deviceId: any;
        deviceName: any;
        id: any;
    }): void;
    _close(): Promise<void>;
    _context({ id, type }: {
        id: any;
        type?: any;
    }, meta: any, local?: boolean): {
        id: any;
        type: any;
    };
    ask(name: any, target: any, ...args: any[]): any;
    verb(ctx: any, verb: any, args: any): Promise<any>;
    _identifyWith(opts: any, from: any): Promise<any>;
}
/**
 * You in a UI, over a pipe to the worker where Cero runs: the verbs take it as they take `me` there.
 *
 * @param {import('streamx').Duplex} ipc
 * @param {Spec} spec
 * @param {ClientOpts} [opts]
 * @returns {Promise<import('../lib/types.js').Root>}
 */
declare function launch(ipc: import('streamx').Duplex, spec: Spec, opts?: ClientOpts): Promise<import('../lib/types.js').Root>;
declare const cero: typeof launch & {
    get: typeof rows.get;
    watch: typeof rows.watch;
    put: typeof rows.put;
    set: typeof rows.set;
    del: typeof rows.del;
    call: typeof rows.call;
    download: typeof rows.download;
    supports: typeof import("../operators/supports.js").supports;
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
    switch: typeof import("../operators/switch.js").change;
    erase(device: import('../lib/types.js').Root['device']): Promise<void>;
} & {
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
    peek: typeof peek;
};
export declare const { put, set, get, del, watch, call, supports, open, close, suspend, resume }: {
    get: typeof rows.get;
    watch: typeof rows.watch;
    put: typeof rows.put;
    set: typeof rows.set;
    del: typeof rows.del;
    call: typeof rows.call;
    download: typeof rows.download;
    supports: typeof import("../operators/supports.js").supports;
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
    switch: typeof import("../operators/switch.js").change;
    erase(device: import('../lib/types.js').Root['device']): Promise<void>;
};
export declare const { invite, accept, decline, revoke, cancel, leave, rotate, reveal, activate }: {
    get: typeof rows.get;
    watch: typeof rows.watch;
    put: typeof rows.put;
    set: typeof rows.set;
    del: typeof rows.del;
    call: typeof rows.call;
    download: typeof rows.download;
    supports: typeof import("../operators/supports.js").supports;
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
    switch: typeof import("../operators/switch.js").change;
    erase(device: import('../lib/types.js').Root['device']): Promise<void>;
};
export declare const { discover, download, calls, send, erase, STATUS, LOGS, SETUP }: {
    get: typeof rows.get;
    watch: typeof rows.watch;
    put: typeof rows.put;
    set: typeof rows.set;
    del: typeof rows.del;
    call: typeof rows.call;
    download: typeof rows.download;
    supports: typeof import("../operators/supports.js").supports;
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
    switch: typeof import("../operators/switch.js").change;
    erase(device: import('../lib/types.js').Root['device']): Promise<void>;
};
declare const change: typeof import("../operators/switch.js").change;
export { change as switch, cero, Client, t, peek };
