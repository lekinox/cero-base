import { Readable } from 'streamx';
declare class Snapshots extends Readable {
    show: (item: any) => any;
    newest: any;
    wanted: boolean;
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
export { Snapshots, changedPart };
