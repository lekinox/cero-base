import { EpochAutobee } from './encryption.js';
export declare class Replica {
    db: import("./index.js").Database;
    store: any;
    network: import("../index.js").Network;
    bee: EpochAutobee;
    _appliedVer: number;
    _skipped: any;
    _applied: boolean;
    _landed: boolean;
    /** @type {{ key: Uint8Array, length: number } | null} */
    _vouched: {
        key: Uint8Array;
        length: number;
    } | null;
    _hooked: number;
    rebuilding: Promise<void>;
    writable: boolean;
    _discovery: any;
    /** @type {Uint8Array[]} */
    known: Uint8Array[];
    _saved: string;
    _meeting: any;
    pushing: Promise<void>;
    _pushed: number;
    _pendingPush: any;
    _onResume: () => void;
    _held: Map<any, any>;
    /** @param {import('./index.js').Database} db */
    constructor(db: import('./index.js').Database);
    open(): Promise<void>;
    close(): Promise<void>;
    append(wrapped: any, ops: any, optimistic: any): Promise<void>;
    _wire(): void;
    _onwritable(): Promise<void>;
    _onWriter(task: any): Promise<void>;
    _boot({ land, heads }?: {
        heads?: any;
        land?: boolean;
    }): Promise<void>;
    _isTrusted(writer: any, view: any, boundReads?: boolean): Promise<boolean>;
    _mostRecentTrusted(target: any, reference: any): Promise<{
        key: Uint8Array;
        length: number;
    }>;
    _vouch(nodes: any, view: any): Promise<void>;
    build(): any[];
    _foreign(view: any): Promise<boolean>;
    _landable(view: any): Promise<number>;
    _onmove(bee?: EpochAutobee): void;
    _rebuild(): Promise<void>;
    _wipe(): Promise<any[]>;
    skip(version: any): void;
    _apply(nodes: any, view: any, host: any): Promise<void>;
    _update(db: any): Promise<void>;
    _meet(): void;
    _keep(known: any): void;
    _holdRoom(): Promise<void>;
    _hold(key: any, end?: number): void;
    _push(name: any): void;
    _send(name: any): Promise<void>;
    setActive(active: any): void;
    waitHeld({ applied, except, timeout }?: {
        applied?: boolean;
        except?: any[];
        timeout?: number;
    }): Promise<boolean>;
    _heard(removed: any, length: any): Promise<boolean>;
}
