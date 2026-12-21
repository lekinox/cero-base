import { end, leave as hangup, mute, share } from './calls.js';
export declare const { get, watch, put, set, del, call, download, tx, supports, hook }: typeof import("./worker.js");
export declare const { open, close, suspend, resume, activate, discover }: typeof import("./worker.js");
export declare const { invite, accept, decline, revoke, cancel, leave, rotate, reveal, send, receive }: typeof import("./worker.js");
export declare const calls: {
    dial: typeof import("./calls.js").dial;
    decline: typeof import("./calls.js").decline;
    end: typeof end;
    leave: typeof hangup;
    mute: typeof mute;
    share: typeof share;
};
export { STATUS, LOGS, SETUP } from '../lib/constants.js';
