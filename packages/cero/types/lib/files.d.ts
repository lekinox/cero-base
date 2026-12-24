declare class Files {
    ctx: any;
    refs: {
        files: any;
    };
    _stores: Map<any, any>;
    _served: Set<any>;
    constructor(ctx: any);
    get rows(): any;
    over(batch: any): any;
    get(name: any, query: any): Promise<any>;
    fill(ref: any, found: any): any;
    _fill(fields: any, row: any): any;
    watch(name: any, query: any): any;
    resolving(ref: any): (found: any) => any;
    put(name: any, { data, type, ...fields }: {
        [x: string]: any;
        data: any;
        type: any;
    }): Promise<any>;
    set(name: any, { id, type, size, url, stamp, from, memberId, index, createdAt, updatedAt, ...fields }: {
        [x: string]: any;
        createdAt: any;
        from: any;
        id: any;
        index: any;
        memberId: any;
        size: any;
        stamp: any;
        type: any;
        updatedAt: any;
        url: any;
    }): Promise<any>;
    _saved(name: any, saved: any): Promise<any> | {
        data: any;
    };
    del(name: any, id: any): any;
    close(): Promise<void>;
    _writing(): Promise<any>;
    _key(stamp: any): any;
    _serve(entry: any, key: any): void;
    bytes(id: any): Promise<any>;
    download(id: any): Promise<any>;
    _blob(id: any, fn: any): Promise<any>;
    file(id: any, { blobId, type }?: {
        coreKey: Uint8Array;
        blobId: import("@cero-base/core/blobs/codec").RawBlobId;
        type: string;
    }): {
        id: any;
        type: string;
        size: number;
        url: any;
    };
    _serves({ coreKey, blobId, type }: {
        blobId: any;
        coreKey: any;
        type: any;
    }): any;
    _resolve(row: any, unserved: any): any;
}
export { Files };
