import { t } from './lib/spec.js';
import * as operators from './operators/index.js';
import { peek } from './operators/peek.js';
import { derive } from './operators/derive.js';
export type Context = import('./lib/types.js').Context;
export type Handle = import('./lib/types.js').Handle;
export type Ref = import('./lib/types.js').Ref;
export type CeroOpts = {
    /**
     * The identity's BIP-39 phrase, as `cero.reveal(me)` gives it: on a new `dir` it recovers that identity.
     */
    phrase?: string;
    /**
     * A device invite, as `cero.invite(me)` gives it on another device of yours: on a new `dir` this device joins that identity once a device of it accepts, with no phrase.
     */
    invite?: string;
    /**
     * With `invite`: called with the request's id as it is sent, the same id `me.requests` shows on the accepting device.
     */
    onpairing?: (id: string) => void;
    /**
     * Mnemonic length when generating a fresh identity.
     */
    phraseWords?: 12 | 24;
    /**
     * Friendly device name persisted on the identity claim.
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
     * Blind relay public keys. Two devices that cannot connect direct, as on mobile carriers, connect through one; the relay forwards encrypted bytes and reads nothing. Direct connections stay direct.
     */
    relays?: Array<string | Uint8Array>;
    /**
     * Incoming-connection filter: `true` refuses the connection.
     */
    firewall?: (remotePublicKey: Uint8Array, payload: unknown) => boolean;
    /**
     * Optional network-isolation label; only same-channel peers connect.
     */
    channel?: string;
    /**
     * Blind-peer public keys. Handles and files are mirrored through them so peers sync even when never online at the same time. Mirrors hold only encrypted blocks — they never read your data.
     */
    mirrors?: Array<string | Uint8Array>;
    /**
     * How many handles search and announce at once besides the ones in use, the ms one stays on after its last use, how many devices a handle keeps to dial by their keys, and how many connections the device keeps at once.
     */
    presence?: {
        active?: number;
        idle?: number;
        known?: number;
        connections?: number;
    };
    /**
     * Where background errors go; the console without one.
     */
    onerror?: (err: Error) => void;
    /**
     * How many handles stay open after their last close, for a reopen; one more closes the least recently used, 0 closes at once. Defaults to 16.
     */
    maxIdleOpen?: number;
    /**
     * Max wait to find another device and be admitted, in ms. Defaults to 30000.
     */
    pairingTimeout?: number;
    /**
     * 32-byte key encrypting local key material (master seed, device keypairs) at rest. Source it from the OS keychain — cero never stores it.
     */
    storageKey?: Uint8Array;
    /**
     * The extensions this instance runs, instead of the ones the spec carries. Build with the same list.
     */
    extensions?: import('./extensions/index.js').Extension[];
    /**
     * Bluetooth at start: `on` (off by default) and `topic` (the default one, else the channel's own); the app turns the radio on and off with `cero.discover`, and nothing is stored. `maxOutbound`/`maxInbound` cap concurrent outbound links and inbound sessions. `pipe` picks the data pipe, `'l2cap'` (default, faster) or `'gatt'`; both peers must match. `backend` injects a bare-bluetooth-shaped backend (tests); with none on the host, `status.nearby` reads `cero.STATUS.UNSUPPORTED`.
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
     * The WebRTC calls run their media on where Cero runs in the UI itself; a window's own without it, none in a worker.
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
 * @property {string} [phrase]                         The identity's BIP-39 phrase, as `cero.reveal(me)` gives it: on a new `dir` it recovers that identity.
 * @property {string} [invite]                         A device invite, as `cero.invite(me)` gives it on another device of yours: on a new `dir` this device joins that identity once a device of it accepts, with no phrase.
 * @property {(id: string) => void} [onpairing]         With `invite`: called with the request's id as it is sent, the same id `me.requests` shows on the accepting device.
 * @property {12 | 24} [phraseWords]                   Mnemonic length when generating a fresh identity.
 * @property {string | null} [name]                    Friendly device name persisted on the identity claim.
 * @property {boolean} [isMobile]                      Marks this device as mobile.
 * @property {Array<{ host: string, port: number }>} [bootstrap]  Custom DHT bootstrap nodes.
 * @property {Array<string | Uint8Array>} [relays]  Blind relay public keys. Two devices that cannot connect direct, as on mobile carriers, connect through one; the relay forwards encrypted bytes and reads nothing. Direct connections stay direct.
 * @property {(remotePublicKey: Uint8Array, payload: unknown) => boolean} [firewall]  Incoming-connection filter: `true` refuses the connection.
 * @property {string} [channel]                        Optional network-isolation label; only same-channel peers connect.
 * @property {Array<string | Uint8Array>} [mirrors]    Blind-peer public keys. Handles and files are mirrored through them so peers sync even when never online at the same time. Mirrors hold only encrypted blocks — they never read your data.
 * @property {{ active?: number, idle?: number, known?: number, connections?: number }} [presence]  How many handles search and announce at once besides the ones in use, the ms one stays on after its last use, how many devices a handle keeps to dial by their keys, and how many connections the device keeps at once.
 * @property {(err: Error) => void} [onerror]            Where background errors go; the console without one.
 * @property {number} [maxIdleOpen]                  How many handles stay open after their last close, for a reopen; one more closes the least recently used, 0 closes at once. Defaults to 16.
 * @property {number} [pairingTimeout]                 Max wait to find another device and be admitted, in ms. Defaults to 30000.
 * @property {Uint8Array} [storageKey]                 32-byte key encrypting local key material (master seed, device keypairs) at rest. Source it from the OS keychain — cero never stores it.
 * @property {import('./extensions/index.js').Extension[]} [extensions]  The extensions this instance runs, instead of the ones the spec carries. Build with the same list.
 * @property {{ on?: boolean, topic?: string, backend?: object | null, maxOutbound?: number, maxInbound?: number, pipe?: 'l2cap' | 'gatt' }} [bluetooth]  Bluetooth at start: `on` (off by default) and `topic` (the default one, else the channel's own); the app turns the radio on and off with `cero.discover`, and nothing is stored. `maxOutbound`/`maxInbound` cap concurrent outbound links and inbound sessions. `pipe` picks the data pipe, `'l2cap'` (default, faster) or `'gatt'`; both peers must match. `backend` injects a bare-bluetooth-shaped backend (tests); with none on the host, `status.nearby` reads `cero.STATUS.UNSUPPORTED`.
 * @property {import('./calls/media.js').Bindings} [webrtc]  The WebRTC calls run their media on where Cero runs in the UI itself; a window's own without it, none in a worker.
 */
/**
 * Open you at `dir`: your identity on this device, made, recovered or linked on a new one.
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
