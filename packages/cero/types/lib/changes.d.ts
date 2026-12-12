import { Readable } from 'streamx';
declare class Snapshots extends Readable {
    _show: (item: any) => any;
    _newest: any;
    _wanted: boolean;
    constructor({ changes, ...opts }?: {
        changes?: boolean;
    });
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
