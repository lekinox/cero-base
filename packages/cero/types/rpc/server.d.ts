import AbortController from 'bare-abort-controller';
import { RPCServer } from '@cero-base/core/rpc';
export type Spec = import('../lib/spec.js').Spec;
export type ServerOpts = {
    /**
     * Directory passed to `cero()` for the local store.
     */
    storage: string;
    /**
     * Optional display name forwarded to `cero()`.
     */
    name?: string;
    /**
     * Custom DHT bootstrap.
     */
    bootstrap?: Array<{
        host: string;
        port: number;
    }>;
    isMobile?: boolean;
    onerror?: (err: Error) => void;
};
declare class Server extends RPCServer {
    storage: any;
    options: {};
    onerror: (...data: any[]) => void;
    me: any;
    starting: Promise<void>;
    contexts: Map<any, any>;
    held: Map<any, any>;
    streams: Set<any>;
    errors: Set<any>;
    stop: AbortController;
    _becoming: Promise<import("../lib/types.js").Context>;
    constructor(ipc: any, spec: any, { storage, onerror, ...options }?: {
        onerror?: (...data: any[]) => void;
    });
    get id(): any;
    get identity(): any;
    _open(): Promise<void>;
    _close(): Promise<void>;
    _start(how: any): Promise<void>;
    _as({ phrase, invite, onpairing }?: {}): Promise<{
        id: any;
        deviceId: any;
        deviceName: any;
    }>;
    _adopt(me: any): void;
    _asked(fn: any): Promise<any>;
    _report(err: any): void;
    _verb({ handle, verb, args }: {
        args: any;
        handle: any;
        verb: any;
    }): Promise<{
        data: Uint8Array<ArrayBufferLike>;
    }>;
    _target(handle: any, ref: any, local: any): any;
    _crossing(out: any): {
        denied: any;
        out?: undefined;
        line?: undefined;
        context?: undefined;
    } | {
        denied?: undefined;
        out?: undefined;
        line?: undefined;
        context?: undefined;
    } | {
        denied?: undefined;
        out: any;
        line?: undefined;
        context?: undefined;
    } | {
        denied?: undefined;
        out?: undefined;
        line: any;
        context?: undefined;
    } | {
        denied?: undefined;
        out?: undefined;
        line?: undefined;
        context: {
            id: any;
            type: any;
        };
    };
    _release(handle: any): Map<any, any>;
    _letGo(): Promise<void>;
    _watch(stream: any): void;
    _link(stream: any): void;
    _follow(stream: any, set: any): void;
}
/**
 * Construct a `Server`, wait for it to be ready, and return it.
 *
 * @param {import('streamx').Duplex} ipc
 * @param {Spec} spec
 * @param {ServerOpts} opts
 * @returns {Promise<Server>}
 */
declare function serve(ipc: import('streamx').Duplex, spec: Spec, opts: ServerOpts): Promise<Server>;
export { serve, Server };
