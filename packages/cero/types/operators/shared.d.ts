import { end, leave as hangup, mute, share } from './calls.js';
export declare const get: typeof import("./crud.js").get, watch: typeof import("./crud.js").watch, put: typeof import("./crud.js").put, set: typeof import("./crud.js").set, del: typeof import("./crud.js").del, call: typeof import("./crud.js").call, transact: typeof import("./transact.js").transact, supports: typeof import("./supports.js").supports, hook: typeof import("./hooks.js").hook;
export declare const open: typeof import("./open.js").open, close: typeof import("./close.js").close, suspend: typeof import("./suspend.js").suspend, resume: typeof import("./resume.js").resume, activate: typeof import("./activate.js").activate, discover: typeof import("./discover.js").discover;
export declare const invite: typeof import("./invite.js").invite, accept: typeof import("./accept.js").accept, decline: typeof import("./decline.js").decline, revoke: typeof import("./revoke.js").revoke, cancel: typeof import("./cancel.js").cancel, leave: typeof import("./leave.js").leave, rotate: typeof import("./rotate.js").rotate, reveal: typeof import("./reveal.js").reveal, send: typeof import("./mail.js").send, receive: typeof import("./mail.js").receive;
export declare const calls: {
    dial: typeof import("./calls.js").dial;
    decline: typeof import("./calls.js").decline;
    end: typeof end;
    leave: typeof hangup;
    mute: typeof mute;
    share: typeof share;
};
export { STATUS, LOGS, SETUP } from '../lib/constants.js';
