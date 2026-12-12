import ReadyResource from 'ready-resource';
declare class Tasks extends ReadyResource {
    _table: any;
    operations: {};
    resolve: any;
    release: () => void;
    onerror: any;
    _running: Map<any, any>;
    _paused: any;
    _saving: Set<any>;
    static operations: {};
    static tasked(operator: any): {
        (ctx: any, ...args: any[]): any;
        start: (ctx: any, ...args: any[]) => any;
    };
    constructor({ table, operations, resolve, release, onerror }: {
        onerror: any;
        operations?: {};
        release?: () => void;
        resolve: any;
        table: any;
    });
    _open(): Promise<void>;
    _close(): void;
    run(op: any, ctx: any, ...args: any[]): Promise<any>;
    start(op: any, ctx: any, ...args: any[]): Promise<void>;
    _matching(op: any, match: any): any[];
    unheard(op: any, match: any): void;
    _task(op: any, ctx: any, args: any): Promise<any>;
    suspend(): void;
    resume(): void;
    cancel(op: any, match: any): Promise<boolean>;
    flush(): Promise<void>;
    _name(op: any): string;
    _save(op: any, scope: any, args: any): Promise<import("@cero-base/core").Row[] | import("@cero-base/core").Row>;
    _start(kept: any, live?: any): any;
    _run(row: any, live: any, signal: any): Promise<any>;
    _release(ctx: any): Promise<void>;
    _end(row: any, ctx: any, out: any): Promise<void>;
}
export { Tasks };
