export declare function column(meta: any, field: any): any;
export declare function stored(meta: any, row: any): any;
export declare function written(meta: any, result: any): any;
export declare function page(rows: any, query: any): {
    data: any;
    total?: undefined;
} | {
    data: Record<string, unknown>[];
    total: number;
};
export declare function reading({ name, store }: {
    name: any;
    store: any;
}, query: any, watch?: boolean): {
    name: any;
    query: any;
    show: ({ data, total }: {
        data: any;
        total: any;
    }) => {
        total?: undefined;
        data: any;
        size?: undefined;
        limit?: undefined;
        offset?: undefined;
    } | {
        data: any;
        size: any;
        limit: any;
        offset: any;
        total: any;
    };
};
