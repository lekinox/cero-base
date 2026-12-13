import { RPCClient } from '@cero-base/core/rpc';
import * as operators from '../operators/index.js';
import * as rows from '../operators/crud.js';
import { t } from '../lib/spec.js';
export type Spec = import('../lib/spec.js').Spec;
export type Context = import('../lib/types.js').Context;
export type Messaging = {
    subscribe: (topic: string) => Promise<void>;
    unsubscribe: (topic: string) => Promise<void>;
    on: (event: 'push', fn: (payload: Uint8Array) => void) => (() => void) | void;
};
export type ClientOpts = {
    /**
     * Where the worker's background errors go, the console without one.
     */
    onerror?: (err: Error) => void;
    /**
     * The platform's messaging service, to follow the handles' push topics.
     */
    push?: Messaging;
    /**
     * On a worker whose store is new, it recovers the identity of this phrase, as `cero(dir, spec, { phrase })`.
     */
    phrase?: string;
    /**
     * On a worker whose store is new, it links to the identity of this device invite, as `cero(dir, spec, { invite })`.
     */
    invite?: string;
    /**
     * With `invite`: the request's id as it is sent.
     */
    onpairing?: (id: string) => void;
    /**
     * The WebRTC a line's media runs on, `react-native-webrtc`; a window's own without it.
     */
    webrtc?: import('../calls/media.js').Bindings;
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
 * @typedef {object} ClientOpts
 * @property {(err: Error) => void} [onerror]  Where the worker's background errors go, the console without one.
 * @property {Messaging} [push]  The platform's messaging service, to follow the handles' push topics.
 * @property {string} [phrase]  On a worker whose store is new, it recovers the identity of this phrase, as `cero(dir, spec, { phrase })`.
 * @property {string} [invite]  On a worker whose store is new, it links to the identity of this device invite, as `cero(dir, spec, { invite })`.
 * @property {(id: string) => void} [onpairing]  With `invite`: the request's id as it is sent.
 * @property {import('../calls/media.js').Bindings} [webrtc]  The WebRTC a line's media runs on, `react-native-webrtc`; a window's own without it.
 */
declare class Client extends RPCClient {
    onerror: (...data: any[]) => void;
    push: any;
    webrtc: any;
    how: {};
    me: any;
    lines: Map<any, any>;
    _unheard: any;
    _following: any;
    _unfollow: () => Promise<void>;
    constructor(ipc: any, spec: any, { onerror, push, webrtc, ...how }?: {
        onerror?: (...data: any[]) => void;
        push?: any;
        webrtc?: any;
    });
    _open(): Promise<void>;
    _hear(): Promise<void>;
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
    supports: typeof import("../operators/supports.js").supports;
    open: typeof import("../operators/open.js").open;
    close: typeof import("../operators/close.js").close;
    suspend: typeof import("../operators/suspend.js").suspend;
    resume: typeof import("../operators/resume.js").resume;
    activate: typeof import("../operators/activate.js").activate;
    discover: typeof import("../operators/discover.js").discover;
    invite: typeof import("../operators/invite.js").invite;
    accept: typeof import("../operators/accept.js").accept;
    decline: typeof import("../operators/decline.js").decline;
    revoke: typeof import("../operators/revoke.js").revoke;
    cancel: typeof import("../operators/cancel.js").cancel;
    leave: typeof import("../operators/leave.js").leave;
    rotate: typeof import("../operators/rotate.js").rotate;
    reveal: typeof import("../operators/reveal.js").reveal;
    send: typeof import("../operators/mail.js").send;
    calls: {
        dial: typeof import("../operators/calls.js").dial;
        decline: typeof import("../operators/calls.js").decline;
        end: typeof import("../operators/calls.js").end;
        leave: typeof import("../operators/calls.js").leave;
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
};
export declare const put: typeof rows.put, set: typeof rows.set, get: typeof rows.get, del: typeof rows.del, watch: typeof rows.watch, call: typeof rows.call, supports: typeof import("../operators/supports.js").supports, open: typeof import("../operators/open.js").open, close: typeof import("../operators/close.js").close, suspend: typeof import("../operators/suspend.js").suspend, resume: typeof import("../operators/resume.js").resume;
export declare const invite: typeof import("../operators/invite.js").invite, accept: typeof import("../operators/accept.js").accept, decline: typeof import("../operators/decline.js").decline, revoke: typeof import("../operators/revoke.js").revoke, cancel: typeof import("../operators/cancel.js").cancel, leave: typeof import("../operators/leave.js").leave, rotate: typeof import("../operators/rotate.js").rotate, reveal: typeof import("../operators/reveal.js").reveal, activate: typeof import("../operators/activate.js").activate;
export declare const discover: typeof import("../operators/discover.js").discover, calls: {
    dial: typeof import("../operators/calls.js").dial;
    decline: typeof import("../operators/calls.js").decline;
    end: typeof import("../operators/calls.js").end;
    leave: typeof import("../operators/calls.js").leave;
    mute: typeof import("../operators/calls.js").mute;
    share: typeof import("../operators/calls.js").share;
}, send: typeof import("../operators/mail.js").send, erase: typeof operators.erase, STATUS: Readonly<{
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
declare const change: typeof import("../operators/switch.js").change;
export { change as switch, cero, Client, t };
