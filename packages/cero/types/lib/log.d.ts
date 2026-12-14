import { Live } from './changes.js';
import { LOGS } from './constants.js';
export type Level = typeof LOGS[keyof typeof LOGS];
export type Log = {
    createdAt: number;
    level: Level;
    event: 'open' | 'close' | 'suspend' | 'resume' | 'startup' | 'write' | 'background';
    code?: string;
};
export type Logger = (entry: Log) => void | Promise<void>;
export declare function level(err: any): any;
export declare const onerror: (err: any) => void;
export declare function startup(sink: any, err: any): void;
export declare class Logs extends Live {
    refs: {
        logs: {
            kind: string;
            fields: string[];
        };
    };
    limit: number;
    onlog: any;
    count: number;
    rows: any[];
    onerror: (err: any) => any;
    constructor({ logs, onlog, onerror }: {
        logs?: number;
        onerror: any;
        onlog: any;
    });
    trace: (what: any, fields: any) => void;
    _add(event: any, err: any): void;
    get(name: any, query: any): {
        data: any;
        total?: undefined;
    } | {
        data: Record<string, unknown>[];
        total: number;
    };
}
