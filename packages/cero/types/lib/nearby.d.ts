declare class Nearby {
    me: any;
    refs: {
        nearby: {
            kind: string;
            fields: string[];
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
    get(name: any, query: any): Promise<{
        data: any;
        total?: undefined;
    } | {
        data: Record<string, unknown>[];
        total: number;
    }>;
    watch(name: any, query: any): import("streamx").Readable<{
        data: any;
        total?: undefined;
    } | {
        data: Record<string, unknown>[];
        total: number;
    }>;
    _tell(): Promise<void>;
    _named(id: any): Promise<any>;
    _attach(conn: any): void;
}
export { Nearby };
