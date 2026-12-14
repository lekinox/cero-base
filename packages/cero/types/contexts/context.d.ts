import ReadyResource from 'ready-resource';
import AbortController from 'bare-abort-controller';
import { Database } from '@cero-base/core';
declare class Context extends ReadyResource {
    id: any;
    onerror: any;
    suspended: boolean;
    _resources: {};
    _owned: Set<any>;
    trace: (what: any, fields: any) => void;
    _asked: any;
    _turning: any;
    _aborter: AbortController;
    _arriving: boolean;
    constructor(id: any, resources?: {}, { ontrace, onerror }?: {
        onerror?: () => void;
    });
    _hold(resources: any): void;
    get _held(): any[];
    _database({ storage, network }: {
        network: any;
        storage: any;
    }, { writer: keyPair, ...opts }: {
        [x: string]: any;
        writer: any;
    }): Database;
    over(database: any): Context;
    _open(): Promise<void>;
    suspend(): any;
    resume(): any;
    _turn(moment: any, suspended: any): any;
    _close(): Promise<void>;
    own(resource: any): any;
    _disown(): void;
    get signal(): AbortController.AbortSignal;
    _stopWith(part: any): any;
    _install(extensions: any, method: any): Promise<PromiseRejectedResult>;
    _extend(extensions: any): Promise<this>;
    _reach(moment: any): Promise<void>;
}
export { Context };
