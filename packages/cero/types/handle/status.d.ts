export declare const status: {
    /** @private */
    _suspend(): Promise<void>;
    /** @private */
    _resume(): Promise<void>;
    /** @private */
    _lifecycle(): any;
    /** @private */
    _status(): Promise<{
        data: {
            role: any;
            writable: any;
            epoch: any;
            suspended: any;
            behind: any;
            version: any;
            nearby: any;
            owed: any;
        };
    }>;
    /** @private */
    _onStatus(fn: any): () => void;
    /** @private */
    _nearby(on: any, opts: any): Promise<any>;
    /** @private */
    _tell(): Promise<void>;
    /** @private */
    _peers(): Promise<{
        data: any[];
        total: number;
        size: number;
    }>;
    /** @private */
    _nameOf(id: any): Promise<any>;
    /** @private */
    _onRadio(fn: any): () => void;
    /** @private */
    _sleep(): Promise<void>;
    /** @private */
    _wake(): Promise<void>;
};
export declare function handoff(handles: any, ms: any, held: any): Promise<void>;
