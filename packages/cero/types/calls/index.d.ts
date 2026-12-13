import { Line } from './line.js';
declare class Calls {
    me: any;
    types: Set<any>;
    lines: Map<any, any>;
    now: () => number;
    _closed: boolean;
    _timer: number;
    _rings: any;
    _seen: Map<any, any>;
    _hangups: Map<any, any>;
    _kept: Map<any, any>;
    constructor(me: any, types: any);
    follow(ctx: any): () => Promise<any>;
    dial(ctx: any, { to, stream, off }?: {
        off?: string[];
        stream?: any;
        to?: any;
    }): any;
    deny(ctx: any, reason: any): Promise<void>;
    gone(id: any, line: any, hangup: any): void;
    unlist(id: any): Promise<void>;
    close(): Promise<void>;
    _hangup(id: any): Promise<any>;
    _resume(): Promise<void>;
    _mark(ctx: any): Promise<void>;
    _open(ctx: any, to: any, stream: any, last: any, off: any): Promise<Line>;
    _seats(ctx: any, device: any): Promise<{
        rows: import("@cero-base/core").Row[] | import("@cero-base/core").Row;
        live: any;
        mine: any;
    }>;
    _queue(fn: any): void;
    _ring(ctx: any, rows: any): Promise<void>;
    _rang(ctx: any, rows: any): Promise<any>;
    _expire(): void;
}
declare function ids(to: any): string[];
export { Calls, ids };
