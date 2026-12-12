declare function readDevices(me: any): Promise<{
    removed: any;
    standing: any;
    mark: Uint8Array<ArrayBufferLike>;
}>;
declare class Sync {
    me: any;
    _unserved: Set<any>;
    _asked: boolean;
    _turns: WeakMap<WeakKey, any>;
    _marks: WeakMap<WeakKey, any>;
    _keeps: WeakMap<WeakKey, any>;
    constructor(me: any);
    get _mirrors(): any;
    run(ctx: any): Promise<void> | Promise<boolean>;
    _all(): Promise<void>;
    _update(ctx: any): Promise<import("@cero-base/core").SingleResult>;
    _keep(ctx: any, fields: any): Promise<import("@cero-base/core").SingleResult>;
    _mark(ctx: any, { removed, mark }: {
        mark: any;
        removed: any;
    }): Promise<void>;
    _syncClosed(): Promise<void>;
    _pass(): Promise<boolean>;
    _report(id: any, err: any): void;
    _untold({ removed, mark }: {
        mark: any;
        removed: any;
    }, stamp: any, fresh: any): Promise<any>;
    _one(id: any, { removed, mark }: {
        mark: any;
        removed: any;
    }, stamp: any): Promise<boolean>;
}
export { Sync, readDevices };
