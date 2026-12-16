import { Context } from './context.js';
declare class SharedContext extends Context {
    type: any;
    _options: {
        me: any;
        spec: any;
        writer: any;
        encryptionKey: any;
    };
    _users: number;
    name: any;
    _joining: boolean;
    _arrived: Promise<this>;
    constructor(me: any, { type, spec, id, writer, encryptionKey }: {
        encryptionKey?: any;
        id?: any;
        spec: any;
        type: any;
        writer?: any;
    });
    close({ all, idle }?: {
        all?: boolean;
        idle?: boolean;
    }): any;
    _close(): Promise<void>;
    _make(): Promise<void>;
    _begin(): void;
    _ready(): void;
    _arrive(): Promise<this>;
    _seat(served?: number): Promise<void>;
    _claim(served: any): Promise<void>;
    _carry(): Promise<void>;
    _standBeside(): Promise<boolean>;
}
declare class Reader extends Context {
    constructor(me: any, spec: any, { key, encryptionKey, epochs }: {
        encryptionKey: any;
        epochs: any;
        key: any;
    });
}
declare function markRemoved(ctx: any, out?: boolean): Promise<void>;
declare class SharedContexts {
    me: any;
    spec: any;
    _contexts: Map<any, any>;
    _idle: Set<any>;
    _active: Map<any, any>;
    _each: Set<any>;
    constructor(me: any, spec: any);
    get live(): SharedContext[];
    each(type: any, fn: any, { readers }?: {
        readers?: boolean;
    }): () => void;
    _began(context: any): () => void;
    get contexts(): SharedContext[];
    /** @param {string} id @returns {SharedContext | null} */
    byId(id: string): SharedContext | null;
    serve(): Promise<void>;
    enter(type: any, { invite, timeout, ...opts }: {
        [x: string]: any;
        invite: any;
        timeout?: number;
    }): Promise<any>;
    _join(type: any, invite: any, timeout: any): Promise<void>;
    _seated(type: any, id: any): Promise<boolean>;
    open(type: any, opts?: {}): Promise<any>;
    arrive(context: any): any;
    cancel(invite: any): Promise<boolean>;
    read(type: any, keys: any): Reader;
    markRemoved: typeof markRemoved;
    hold(type: any, opts?: {}): Promise<any>;
    _opening(type: any, spec: any, opts: any, again?: boolean): any;
    shut(id: any): Promise<void>;
    _forget(context: any): void;
    _letGo(context: any): any;
    close(): Promise<void>;
}
export { SharedContext, SharedContexts };
