import ReadyResource from 'ready-resource';
/**
 * One sealed message on its way to an address: written to a fresh core, announced to peers
 * receiving at the address, and deposited on `mirrors` for an owner who is offline.
 * `delivered` resolves once it is stored, by the owner or by a mirror holding it for them.
 * Given a `core` instead, it announces that core as it is; given a `name`, the core is the
 * store's core of that name, and a message it already holds is not written twice. `sealed` says
 * the message is sealed to the address already.
 */
export declare class Post extends ReadyResource {
    network: import("../index.js").Network;
    address: Uint8Array<ArrayBufferLike>;
    message: any;
    mirrors: Uint8Array<ArrayBufferLike>[];
    name: string;
    /** @type {Promise<void>} */
    delivered: Promise<void>;
    /** @private */
    private _ondelivered;
    /** @private */
    private _core;
    /** @private */
    private _session;
    /** @private */
    private _discovery;
    /**
     * @param {{ network: import('../network/index.js').Network, address: Uint8Array, message: Uint8Array | null, mirrors?: Uint8Array[], core?: import('hypercore'), name?: string, sealed?: boolean }} opts
     */
    constructor({ network, address, message, mirrors, core, name, sealed }: {
        network: import('../network/index.js').Network;
        address: Uint8Array;
        message: Uint8Array | null;
        mirrors?: Uint8Array[];
        core?: import('hypercore');
        name?: string;
        sealed?: boolean;
    });
    /** @private */
    private _open;
    wait(): Promise<void>;
    /** The key of the core it travels in, once opened. */
    get key(): any;
    /** @private */
    private _close;
}
