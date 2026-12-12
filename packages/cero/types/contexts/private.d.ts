import { Identity } from '@cero-base/core';
import { Context } from './context.js';
import { Sync } from '../lib/sync.js';
declare class PrivateContext extends Context {
    local: any;
    _options: {
        invite: any;
        phrase: any;
    };
    _kept: PromiseWithResolvers<any>;
    _sync: Sync;
    _setup: any;
    _pointer: any;
    _setups: Promise<any>;
    _letGo: any;
    _swap: {
        committing: boolean;
        abort: () => Promise<any>;
    };
    constructor(device: any, { invite, phrase }?: {});
    get _held(): any[];
    sync(ctx: any): Promise<void> | Promise<boolean>;
    _make(): Promise<void>;
    _typeRefs(): void;
    _begin(): void;
    _ready(): Promise<void>;
    _finishSetup(): Promise<void>;
    static launch(dir: any, spec: any, { invite, phrase, signal, ...options }?: {}): Promise<PrivateContext>;
    _handoff(): Promise<void>;
    resume(): any;
    _abandon(): Promise<PromiseSettledResult<any>[]>;
    swap(change: any): Promise<PrivateContext>;
    _stage(options: any): Promise<any>;
    _close(): Promise<void>;
    _create(): Promise<{
        identity: Identity;
        writer: {
            publicKey: any;
            secretKey: any;
        };
        setup: any;
    }>;
    _recover(phrase: any): Promise<{
        identity: Identity;
        writer: {
            publicKey: any;
            secretKey: any;
        };
        setup: any;
    }>;
    _link(invite: any): Promise<{
        identity: Identity;
        writer: {
            publicKey: any;
            secretKey: any;
        };
        key: any;
        epochs: {
            epoch: number;
            stamp: number;
            entropy: Uint8Array;
        }[];
        setup: string;
    }>;
    _keep(identity: any): Promise<void>;
    _writer(setup: any, anew?: boolean): Promise<{
        writer: {
            publicKey: any;
            secretKey: any;
        };
        setup: any;
    }>;
}
export { PrivateContext };
