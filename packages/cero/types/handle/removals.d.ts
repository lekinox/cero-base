export declare const removals: {
    /** @private */
    _prune(child: any, stamp: any, timeout?: number): any;
    /** @private */
    _compare(child: any, timeout: any): Promise<boolean>;
    /** @private */
    _teach(child: any, stamp: any, timeout: any): Promise<boolean>;
    /** @private */
    _record(child: any, marks: any, timeout: any): Promise<boolean>;
    /** @private */
    _mark(id: any, marks: any): Promise<void>;
    /** @private */
    _unseat(child: any, removed: any): Promise<void>;
    /** @private */
    _pruneAll(): Promise<void>;
    /** @private */
    _tellClosed(): any;
    /** @private */
    _pass(): Promise<void>;
    /** @private */
    _marked(row: any, lists: any): Promise<boolean>;
    /** @private */
    _lists(): Promise<{
        removed: Uint8Array<ArrayBufferLike>;
        standing: Uint8Array<ArrayBufferLike>;
        marked: any;
    }>;
    /** @private */
    _stamp(): Promise<any>;
    /** @private */
    _tellOne(id: any, stamp: any, marked: any, turn?: boolean): Promise<any>;
    /** @private */
    _wait(id: any, stamp: any, marked: any): void;
    /** @private */
    _turns(): Promise<void>;
    /** @private */
    _tellRoom(id: any, stamp: any, marked: any, turn: any): Promise<any>;
};
