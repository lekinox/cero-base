import { Readable } from 'streamx';
export declare class Live {
    _told: Set<any>;
    watch(name: any, query: any): Readable<any>;
    _changed(): void;
}
declare class Snapshots extends Readable {
    show: (item: any) => any;
    _source: any;
    _newest: any;
    _wanted: boolean;
    constructor({ changes }?: {
        changes?: boolean;
    });
    follow(source: any, map?: (item: any) => any, ignore?: any): this;
    _predestroy(): void;
    _read(done: any): void;
    add(item: any): void;
}
declare function changedPart(held: any, rows: any): {
    start: number;
    drop: number;
    rows: any;
};
declare function replace(held: any, start: any, drop: any, rows: any): any;
export { Snapshots, changedPart, replace };
