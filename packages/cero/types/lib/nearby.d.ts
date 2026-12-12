declare class Nearby {
    me: any;
    refs: {
        nearby: {
            kind: string;
        };
    };
    _info: {
        id: any;
        proof: string;
        name: any;
        isMobile: boolean;
    };
    _heard: Map<any, any>;
    _links: Map<any, any>;
    _senders: Set<any>;
    constructor(me: any);
    get(): Promise<{
        data: any[];
    }>;
    watch(): import("streamx").Readable<{
        data: any[];
    }>;
    _tell(): Promise<void>;
    _named(id: any): Promise<any>;
    _attach(conn: any): void;
}
export { Nearby };
