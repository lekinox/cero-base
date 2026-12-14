import { end, leave as hangup, mute, share } from './calls.js';
export declare const get: typeof import("./crud.js").get, watch: typeof import("./crud.js").watch, put: (ref: import("./crud.js").Ref, row: import("./crud.js").Row, opts?: object) => Promise<import("./crud.js").SingleResult>, set: (ref: import("./crud.js").Ref, row: import("./crud.js").Row, opts?: {
    upsert?: boolean;
}) => Promise<import("./crud.js").SingleResult>, del: typeof import("./crud.js").del, call: (ref: import("./crud.js").Ref, data?: import("./crud.js").Row, opts?: object) => Promise<void>, tx: typeof import("./tx.js").tx, supports: typeof import("./supports.js").supports, hook: typeof import("./hooks.js").hook;
export declare const open: typeof import("./context.js").open, close: typeof import("./context.js").close, suspend: typeof import("./context.js").suspend, resume: typeof import("./context.js").resume, activate: typeof import("./context.js").activate, discover: typeof import("./context.js").discover;
export declare const invite: typeof import("./invite.js").invite, accept: typeof import("./invite.js").accept, decline: typeof import("./invite.js").decline, revoke: typeof import("./invite.js").revoke, cancel: typeof import("./invite.js").cancel, leave: typeof import("./leave.js").leave, rotate: typeof import("./context.js").rotate, reveal: typeof import("./context.js").reveal, send: (ctx: import("./mail.js").Context, to: string, value: unknown, opts?: {
    keep?: boolean;
}) => Promise<void>, receive: typeof import("./mail.js").receive;
export declare const calls: {
    dial: typeof import("./calls.js").dial;
    decline: typeof import("./calls.js").decline;
    end: typeof end;
    leave: typeof hangup;
    mute: typeof mute;
    share: typeof share;
};
export { STATUS, LOGS, SETUP } from '../lib/constants.js';
