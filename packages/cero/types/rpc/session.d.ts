export declare function pipe(ipc: any, spec: any): any;
/**
 * Inspect the worker's store before choosing how to open it.
 * @param {import('streamx').Duplex} ipc
 * @param {import('../lib/spec.js').Spec} spec
 * @returns {Promise<'ready' | 'recovering' | 'linking' | null>}
 */
export declare function peek(ipc: import('streamx').Duplex, spec: import('../lib/spec.js').Spec): Promise<'ready' | 'recovering' | 'linking' | null>;
export declare function identify(rpc: any, signature: any, options: any, from: any): Promise<any>;
export declare function details(err: any): {
    message: any;
    code: any;
    reason: any;
    rule: any;
    fatal: any;
    stack: any;
    level: any;
};
export declare function errorOf({ message, ...fields }: {
    [x: string]: any;
    message: any;
}): Error & {
    [x: string]: any;
};
export declare function failure(err: any): any;
export declare function fail(err: any): void;
export declare function hear(stream: any, onerror: any): void;
