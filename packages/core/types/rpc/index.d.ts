import ReadyResource from 'ready-resource';
/**
 * Shared RPC peer: wraps an IPC duplex in a length-framed stream and constructs the spec's
 * hrpc binding.
 */
declare class RPCPeer extends ReadyResource {
    ipc: import("streamx").Duplex<import("streamx").DuplexEvents>;
    spec: Spec;
    /** @type {import('framed-stream')} */
    framed: import('framed-stream');
    rpc: object;
    /**
     * @param {object} opts
     * @param {import('streamx').Duplex} opts.ipc           Duplex IPC stream (e.g. a socket or pipe).
     * @param {import('./index.js').Spec} opts.spec         Spec object exposing `rpc` and `schema`.
     */
    constructor({ ipc, spec }?: {
        ipc: import('streamx').Duplex;
        spec: import('./index.js').Spec;
    });
    /** @private */
    private _open;
    /** @private */
    private _close;
}
/**
 * Server-side RPC adapter — serves the spec's handlers over the framed IPC
 * stream. All wiring lives in {@link RPCPeer}; this is the server-named role.
 */
export declare class RPCServer extends RPCPeer {
}
/**
 * Client-side RPC adapter — issues requests over the framed IPC stream.
 * All wiring lives in {@link RPCPeer}; this is the client-named role.
 */
export declare class RPCClient extends RPCPeer {
}
export type Spec = {
    /**
     * hyperschema-shaped module.
     */
    schema: {
        encode: (type: string, value: unknown) => Uint8Array;
        decode: (type: string, buf: Uint8Array) => unknown;
    };
    /**
     * hrpc constructor used by RPCServer/RPCClient.
     */
    rpc?: new (stream: import('streamx').Duplex) => object;
    /**
     * Filled in by `bindCodec`.
     */
    codec?: Codec;
};
export type Codec = {
    encodeRow: (type: string, row: Record<string, unknown>) => Uint8Array;
    decodeRow: (type: string, buf: Uint8Array) => Record<string, unknown>;
    encodeRows: (type: string, rows: Record<string, unknown>[]) => Uint8Array;
    decodeRows: (type: string, buf: Uint8Array) => Record<string, unknown>[];
    encodeCreate: (row: Record<string, unknown>) => Uint8Array;
    decodeCreate: (buf: Uint8Array) => Record<string, unknown>;
    encodeAction: (handle: Record<string, {
        schema?: string;
    }>, op: string, data: unknown) => Uint8Array;
    decodeAction: (handle: Record<string, {
        schema?: string;
    }>, op: string, buf: Uint8Array) => unknown;
};
/**
 * @typedef {object} Spec
 * @property {{ encode: (type: string, value: unknown) => Uint8Array, decode: (type: string, buf: Uint8Array) => unknown }} schema   hyperschema-shaped module.
 * @property {new (stream: import('streamx').Duplex) => object} [rpc]                                    hrpc constructor used by RPCServer/RPCClient.
 * @property {Codec} [codec]                                                                             Filled in by `bindCodec`.
 *
 * @typedef {object} Codec
 * @property {(type: string, row: Record<string, unknown>) => Uint8Array} encodeRow
 * @property {(type: string, buf: Uint8Array) => Record<string, unknown>} decodeRow
 * @property {(type: string, rows: Record<string, unknown>[]) => Uint8Array} encodeRows
 * @property {(type: string, buf: Uint8Array) => Record<string, unknown>[]} decodeRows
 * @property {(row: Record<string, unknown>) => Uint8Array} encodeCreate
 * @property {(buf: Uint8Array) => Record<string, unknown>} decodeCreate
 * @property {(handle: Record<string, { schema?: string }>, op: string, data: unknown) => Uint8Array} encodeAction
 * @property {(handle: Record<string, { schema?: string }>, op: string, buf: Uint8Array) => unknown} decodeAction
 */
/**
 * Attach a `codec` namespace to a hyperschema-shaped `spec`.
 *
 * @param {Spec} spec
 * @returns {Spec}
 */
export declare function bindCodec(spec: Spec): Spec;
export {};
