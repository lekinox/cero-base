declare class Files {
    ctx: any;
    refs: {
        files: {
            kind: string;
        };
    };
    _stores: Map<any, any>;
    _served: Set<any>;
    constructor(ctx: any);
    get rows(): any;
    over(batch: any): any;
    get(name: any, query: any): Promise<any>;
    filed(ref: any, found: any): any;
    _filed(fields: any, row: any): any;
    watch(name: any, query: any): any;
    resolving(ref: any): (found: any) => any;
    put(name: any, { data, type, name: called, from }: {
        data: any;
        from?: any;
        name?: any;
        type: any;
    }): Promise<{
        data: any;
    }>;
    del(name: any, id: any): any;
    close(): Promise<void>;
    _writing(): Promise<any>;
    _key(stamp: any): any;
    _serve(entry: any, key: any): void;
    bytes(id: any): Promise<Uint8Array<ArrayBufferLike>>;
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
