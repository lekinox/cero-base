declare const shown: (row: any) => {
    id: any;
    handle: any;
    type: any;
    name: any;
};
declare class Topics {
    me: any;
    refs: {
        topics: {
            kind: string;
            fields: string[];
        };
    };
    _watching: Set<any>;
    _turn: any;
    _queued: {
        list: boolean;
        contexts: Set<any>;
    };
    constructor(me: any);
    get(name: any, query: any): Promise<any>;
    watch(name: any, query: any): import("streamx").Readable<any>;
    read(payload: any): Promise<{
        id: any;
        type: any;
        name: any;
        newer: boolean;
        ref: string;
        row: any;
    }>;
    follow(ctx?: any): any;
    track(ctx: any): () => void;
    seal(ctx: any): any;
    _list(): Promise<void>;
    _row(listed: any, have: any): Promise<void>;
    _write(op: any, row: any): Promise<void>;
    _writers(ctx: any, sealing?: boolean): Promise<void>;
}
declare function read(storage: any, spec: any, payload: any, local: any): Promise<{
    id: any;
    type: any;
    name: any;
    newer: boolean;
    ref: string;
    row: any;
}>;
export { Topics, shown, read };
