export declare const topics: {
    /** @private */
    _onTopics(fn: any): () => any;
    /** @private */
    _topics(query: any): Promise<{
        data: any;
        total?: undefined;
        size?: undefined;
    } | {
        data: Record<string, unknown>[];
        total: number;
        size: number;
    }>;
    /** @private */
    _index(child?: any): any;
    /** @private */
    _seal(child: any): any;
    /** @private */
    _follow(): Promise<void>;
    /** @private */
    _put(row: any): Promise<void>;
    /** @private */
    _drop(id: any): Promise<void>;
    /** @private */
    _topic(child: any, sealing?: boolean): Promise<void>;
    /** @private */
    _row(h: any, have: any): Promise<void>;
    /** @private */
    _receive(payload: any): Promise<{
        id: string;
        type: string;
        name: string | null;
        newer: boolean;
        ref: string | null;
        row: object | null;
    }>;
};
export declare function topical(row: any): boolean;
export declare function sameBytes(a: any, b: any): boolean;
