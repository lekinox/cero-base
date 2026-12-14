import { t } from './lib/spec.js';
import * as operators from './operators/index.js';
import { peek } from './operators/peek.js';
import { derive } from './operators/derive.js';
export type Context = import('./lib/types.js').Context;
export type Handle = import('./lib/types.js').Handle;
export type Ref = import('./lib/types.js').Ref;
export type CeroOpts = {
    /**
     * Recover an identity in a new directory with its BIP-39 phrase.
     */
    phrase?: string;
    /**
     * Link a new device with an invite from another device of yours.
     */
    invite?: string;
    /**
     * Receives the id shown in `me.requests` on the accepting device.
     */
    onpairing?: (id: string) => void;
    /**
     * Recovery phrase length for a new identity. Defaults to 12 words.
     */
    identity?: {
        words?: 12 | 24;
    };
    /**
     * Wait per pairing step in milliseconds. Defaults to 30000. Zero waits indefinitely.
     */
    pairing?: {
        timeout?: number;
    };
    /**
     * Number of unused handles to keep open. Defaults to 16. Zero closes them immediately.
     */
    handles?: {
        idle?: number;
    };
    /**
     * Device name saved on first open.
     */
    name?: string | null;
    /**
     * Marks this device as mobile.
     */
    isMobile?: boolean;
    /**
     * Custom DHT bootstrap nodes.
     */
    bootstrap?: Array<{
        host: string;
        port: number;
    }>;
    /**
     * Blind relay keys for peers that cannot connect directly.
     */
    relays?: Array<string | Uint8Array>;
    /**
     * Return true to refuse a connection.
     */
    firewall?: (remotePublicKey: Uint8Array, payload: unknown) => boolean;
    /**
     * Only peers on the same channel connect.
     */
    channel?: string;
    /**
     * Keys of peers that mirror encrypted blocks for offline delivery.
     */
    mirrors?: Array<string | Uint8Array>;
    /**
     * Background handles, idle time in ms, remembered devices per handle and connection limit.
     */
    presence?: {
        active?: number;
        idle?: number;
        known?: number;
        connections?: number;
    };
    /**
     * Receive structured lifecycle and error events.
     */
    onlog?: import('./lib/log.js').Logger;
    /**
     * Recent events retained in memory for `me.logs`. Defaults to zero.
     */
    logs?: number;
    /**
     * Handle private background errors. Defaults to redacted console output.
     */
    onerror?: (err: Error) => void;
    /**
     * App-managed 32-byte key for local storage. Keep it in the OS keychain.
     */
    storageKey?: Uint8Array;
    /**
     * Pass the same array as the build when using inline extensions.
     */
    extensions?: import('./extensions/index.js').Extension[];
    /**
     * Pass the functions registered inline at build time. A module path in the build supplies them automatically.
     */
    operators?: import('./lib/spec.js').Operators;
    /**
     * Discovery starts off. Peers must use the same topic and pipe. The default pipe is l2cap.
     */
    bluetooth?: {
        on?: boolean;
        topic?: string;
        backend?: object | null;
        maxOutbound?: number;
        maxInbound?: number;
        pipe?: 'l2cap' | 'gatt';
    };
    /**
     * WebRTC bindings for local media. Defaults to the window's own.
     */
    webrtc?: import('./calls/media.js').Bindings;
};
/**
 * @typedef {import('./lib/types.js').Context} Context
 * @typedef {import('./lib/types.js').Handle} Handle
 * @typedef {import('./lib/types.js').Ref} Ref
 */
/**
 * @typedef {object} CeroOpts
 * @property {string} [phrase] Recover an identity in a new directory with its BIP-39 phrase.
 * @property {string} [invite] Link a new device with an invite from another device of yours.
 * @property {(id: string) => void} [onpairing] Receives the id shown in `me.requests` on the accepting device.
 * @property {{ words?: 12 | 24 }} [identity] Recovery phrase length for a new identity. Defaults to 12 words.
 * @property {{ timeout?: number }} [pairing] Wait per pairing step in milliseconds. Defaults to 30000. Zero waits indefinitely.
 * @property {{ idle?: number }} [handles] Number of unused handles to keep open. Defaults to 16. Zero closes them immediately.
 * @property {string | null} [name] Device name saved on first open.
 * @property {boolean} [isMobile] Marks this device as mobile.
 * @property {Array<{ host: string, port: number }>} [bootstrap] Custom DHT bootstrap nodes.
 * @property {Array<string | Uint8Array>} [relays] Blind relay keys for peers that cannot connect directly.
 * @property {(remotePublicKey: Uint8Array, payload: unknown) => boolean} [firewall] Return true to refuse a connection.
 * @property {string} [channel] Only peers on the same channel connect.
 * @property {Array<string | Uint8Array>} [mirrors] Keys of peers that mirror encrypted blocks for offline delivery.
 * @property {{ active?: number, idle?: number, known?: number, connections?: number }} [presence] Background handles, idle time in ms, remembered devices per handle and connection limit.
 * @property {import('./lib/log.js').Logger} [onlog] Receive structured lifecycle and error events.
 * @property {number} [logs] Recent events retained in memory for `me.logs`. Defaults to zero.
 * @property {(err: Error) => void} [onerror] Handle private background errors. Defaults to redacted console output.
 * @property {Uint8Array} [storageKey] App-managed 32-byte key for local storage. Keep it in the OS keychain.
 * @property {import('./extensions/index.js').Extension[]} [extensions] Pass the same array as the build when using inline extensions.
 * @property {import('./lib/spec.js').Operators} [operators] Pass the functions registered inline at build time. A module path in the build supplies them automatically.
 * @property {{ on?: boolean, topic?: string, backend?: object | null, maxOutbound?: number, maxInbound?: number, pipe?: 'l2cap' | 'gatt' }} [bluetooth] Discovery starts off. Peers must use the same topic and pipe. The default pipe is l2cap.
 * @property {import('./calls/media.js').Bindings} [webrtc] WebRTC bindings for local media. Defaults to the window's own.
 */
/**
 * Open the local identity, or create, recover or link one on first use.
 *
 * @param {string} dir  Data directory.
 * @param {import('./lib/spec.js').Spec} spec  Built spec, the output of `cero/build`.
 * @param {CeroOpts} [opts]
 * @returns {Promise<import('./lib/types.js').Root>}
 */
declare function launch(dir: string, spec: import('./lib/spec.js').Spec, opts?: CeroOpts): Promise<import('./lib/types.js').Root>;
declare const cero: typeof launch & typeof operators & {
    peek: typeof peek;
    derive: typeof derive;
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
export * from './operators/index.js';
export { cero, peek, derive, t };
