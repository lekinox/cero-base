import ReadyResource from 'ready-resource';
import { Storage, Network, Mailbox, Identity } from '@cero-base/core';
import { FileServer } from '@cero-base/core/blobs/server';
import { Mail } from './mail.js';
import { Logs } from './log.js';
declare class Device extends ReadyResource {
    options: import("../index.js").CeroOpts & {
        identity: {
            words: 12 | 24;
        };
        pairing: {
            timeout: number;
        };
        handles: {
            idle: number;
        };
    };
    dir: any;
    spec: any;
    _path: any;
    storage: Storage;
    logs: Logs;
    owner: {
        trace: (what: any, fields: any) => void;
    };
    local: any;
    name: string;
    id: any;
    network: Network;
    mailbox: Mailbox;
    bluetooth: any;
    tasks: any;
    files: FileServer;
    calls: any;
    mail: Mail;
    pulse: any;
    served: Map<any, any>;
    links: Set<any>;
    launched: number;
    pruned: number;
    _lock: any;
    keyPair: any;
    _topic: (topic: any) => any;
    constructor(dir: any, spec: any, { lock, ...options }?: {
        lock?: any;
    });
    _open(): Promise<void>;
    _keyOf(key: any, { blob, type }: {
        blob: any;
        type: any;
    }): {
        key: any;
        encryptionKey: any;
    };
    follow(me: any, key: any, opts: any): Promise<{
        once(event: 'ready', listener: () => void): /*elided*/ any;
        once(event: 'close', listener: () => void): /*elided*/ any;
        once(event: string | symbol, listener: (...args: any[]) => void): /*elided*/ any;
        off(event: 'ready', listener: () => void): /*elided*/ any;
        off(event: 'close', listener: () => void): /*elided*/ any;
        off(event: string | symbol, listener: (...args: any[]) => void): /*elided*/ any;
        emit(event: 'ready'): boolean;
        emit(event: 'close'): boolean;
        emit(event: string | symbol, ...args: any[]): boolean;
        me: any;
        wait: any;
        _tracks: Map<any, any>;
        _byKey: Map<any, any>;
        _changes: any;
        client: any;
        _early: Set<any>;
        _syncing: Set<any>;
        _queue: Set<any>;
        _unsure: Set<any>;
        _replays: Set<any>;
        _lengths: Map<any, any>;
        connection: number;
        _began: number;
        _report: (err: any) => void;
        _open(): void;
        heard: any[];
        _hear(ctx: any): () => any;
        _close(): Promise<void>;
        suspend(): any;
        resume(): void;
        get _live(): boolean;
        _list(): Promise<void>;
        _add(row: any): Promise<void>;
        _drop(id: any): Promise<void>;
        _rotate(track: any, row: any): void;
        _connected(): void;
        _greet(track: any): void;
        applied(ctx: any, writerKey: any, length: any): void | Set<any>;
        _wrote(id: any, track: any): void | Set<any>;
        _paced(track: any, at: any): void;
        _owe(track: any): void;
        _tell(track: any, at: any): void;
        _noticed(publicKey: any, bumped: any): void;
        _admit(track: any): boolean;
        _pump(): void;
        _pick(): any;
        _sync(track: any): Promise<void>;
        _landing(track: any): Promise<void>;
        _keep(track: any): void;
        _save(track: any): void;
        _end(track: any): Promise<void>;
        opening: Promise<void> | null;
        closing: Promise<void> | null;
        opened: boolean;
        closed: boolean;
        ready(): Promise<void>;
        close(): Promise<void>;
        on(event: 'ready', listener: () => void): /*elided*/ any;
        on(event: 'close', listener: () => void): /*elided*/ any;
        on(event: string | symbol, listener: (...args: any[]) => void): /*elided*/ any;
    }>;
    remove(): Promise<void>;
    static lock(dir: any): Promise<any>;
    static settle(dir: any): Promise<void>;
    static sweep(dir: any): any;
    static commit(dir: any): Promise<void>;
    radio(keyPair: any): Promise<void>;
    nearby(on: any, opts?: {}): Promise<void>;
    suspend(): Promise<void>;
    resume(): Promise<void>;
    _close(): Promise<void>;
    static peek(dir: any, spec: any, { storageKey }?: {}): Promise<"linking" | "ready" | "recovering">;
    static keyPair(secretKey: any): {
        publicKey: any;
        secretKey: any;
    };
    static normalize({ device, proof, publicKey: identity, encryptionKey }: {
        device: any;
        encryptionKey: any;
        proof: any;
        publicKey: any;
    }): {
        publicKey: any;
        secretKey: any;
        proof: any;
        identity: any;
        encryptionKey: any;
    };
    static identity({ secretKey, identity: publicKey, encryptionKey, proof }: {
        encryptionKey: any;
        identity: any;
        proof: any;
        secretKey: any;
    }, seed?: any): Identity;
}
declare function refs(ctx: any, store: any): any;
declare function fileOf(coreKey: any, { blockOffset, blockLength, byteOffset, byteLength }: {
    blockLength: any;
    blockOffset: any;
    byteLength: any;
    byteOffset: any;
}, type: any): string;
declare function box(ref: any): {
    list: () => Promise<any>;
    get: (id: any) => Promise<any>;
    put: (mail: any) => Promise<import("@cero-base/core").SingleResult>;
    del: (id: any) => Promise<void>;
};
export { Device, refs, fileOf, box };
