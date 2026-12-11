import ReadyResource from 'ready-resource';
import { Identity } from '@cero-base/core/identity';
import { Database } from '@cero-base/core/database';
import { Mailbox } from '@cero-base/core/mailbox';
import { Blobs } from '@cero-base/core/blobs';
import { FileServer } from '@cero-base/core/blobs/server';
export { Ref } from '../lib/refs.js';
export declare const durations: {
    close: number;
    carry: number;
    file: number;
};
export type Network = import('@cero-base/core/network').Network;
export type Local = import('../local/index.js').Local;
export type Spec = import('../lib/spec.js').Spec;
export type KeyPair = import('@cero-base/core/identity').KeyPair;
export type HandleOpts = {
    /**
     * Parent handle when this is a child slot.
     */
    parent?: Handle;
    /**
     * Long-lived user identity. Inherited from `parent` if omitted.
     */
    identity?: Identity;
    /**
     * Shared swarm. Inherited from `parent` if omitted.
     */
    network?: Network;
    /**
     * Pre-existing Corestore. Falls back to `parent.store.store`.
     */
    store?: import('corestore');
    /**
     * Built cero spec.
     */
    spec?: Spec;
    /**
     * Root only, and required there: the device store for handle keypairs and mail.
     */
    local?: Local;
    /**
     * Root only: the device's mailbox, its boxes in `local`, open before the network.
     */
    mailbox?: Mailbox;
    /**
     * Owned HypercoreStorage to close on shutdown.
     */
    storage?: import('hypercore-storage');
    /**
     * Owned identity discovery to destroy on shutdown.
     */
    discovery?: {
        destroy(): Promise<void>;
    };
    /**
     * Data directory (root handles only).
     */
    dir?: string;
    /**
     * Pass-through cero(...) options.
     */
    opts?: import('../index.js').CeroOpts;
    /**
     * Existing database key.
     */
    key?: Uint8Array;
    /**
     * Existing encryption key.
     */
    encryptionKey?: Uint8Array;
    /**
     * Rotation epochs delivered at join.
     */
    epochs?: Array<{
        epoch: number;
        entropy: Uint8Array;
    }>;
    /**
     * Corestore namespace.
     */
    namespace?: string;
    /**
     * Writer keypair.
     */
    keyPair?: KeyPair;
    /**
     * Root only: the radio, up before the root opens.
     */
    bluetooth?: import('../lib/bluetooth.js').Bluetooth | null;
    /**
     * Root only: provision this device as it opens, its genesis or its recovery.
     */
    bootstrap?: {
        name?: string | null;
        isMobile?: boolean;
        recovering?: boolean;
        timeout?: number;
    } | null;
};
export type CreateChildOpts = {
    name?: string | null;
};
export type JoinChildOpts = {
    timeout?: number;
};
export type HandleExtra = {
    /**
     * Display name; set on child handles by the owner flow.
     */
    name?: string | null;
    /**
     * `profile` ref, attached dynamically when the schema declares one.
     */
    profile?: import('../lib/refs.js').Ref;
    /**
     * `members` ref, attached dynamically when the schema declares one.
     */
    members?: import('../lib/refs.js').Ref;
};
export type Child = Handle & HandleExtra;
export type Context = Handle & Record<string, import('../lib/refs.js').Ref>;
/**
 * @typedef {import('@cero-base/core/network').Network} Network
 * @typedef {import('../local/index.js').Local} Local
 * @typedef {import('../lib/spec.js').Spec} Spec
 * @typedef {import('@cero-base/core/identity').KeyPair} KeyPair
 *
 * @typedef {object} HandleOpts
 * @property {Handle} [parent]                 Parent handle when this is a child slot.
 * @property {Identity} [identity]             Long-lived user identity. Inherited from `parent` if omitted.
 * @property {Network} [network]               Shared swarm. Inherited from `parent` if omitted.
 * @property {import('corestore')} [store]    Pre-existing Corestore. Falls back to `parent.store.store`.
 * @property {Spec} [spec]                     Built cero spec.
 * @property {Local} [local]                   Root only, and required there: the device store for handle keypairs and mail.
 * @property {Mailbox} [mailbox]               Root only: the device's mailbox, its boxes in `local`, open before the network.
 * @property {import('hypercore-storage')} [storage]  Owned HypercoreStorage to close on shutdown.
 * @property {{ destroy(): Promise<void> }} [discovery]  Owned identity discovery to destroy on shutdown.
 * @property {string} [dir]                    Data directory (root handles only).
 * @property {import('../index.js').CeroOpts} [opts]  Pass-through cero(...) options.
 * @property {Uint8Array} [key]                Existing database key.
 * @property {Uint8Array} [encryptionKey]      Existing encryption key.
 * @property {Array<{ epoch: number, entropy: Uint8Array }>} [epochs]  Rotation epochs delivered at join.
 * @property {string} [namespace]              Corestore namespace.
 * @property {KeyPair} [keyPair]               Writer keypair.
 * @property {import('../lib/bluetooth.js').Bluetooth | null} [bluetooth]  Root only: the radio, up before the root opens.
 * @property {{ name?: string | null, isMobile?: boolean, recovering?: boolean, timeout?: number } | null} [bootstrap]  Root only: provision this device as it opens, its genesis or its recovery.
 *
 * @typedef {object} CreateChildOpts
 * @property {string | null} [name]
 *
 * @typedef {object} JoinChildOpts
 * @property {number} [timeout]
 *
 * @typedef {object} HandleExtra
 * @property {string | null} [name]                       Display name; set on child handles by the owner flow.
 * @property {import('../lib/refs.js').Ref} [profile]    `profile` ref, attached dynamically when the schema declares one.
 * @property {import('../lib/refs.js').Ref} [members]    `members` ref, attached dynamically when the schema declares one.
 *
 * @typedef {Handle & HandleExtra} Child  A child handle plus its dynamically-attached refs.
 *
 * @typedef {Handle & Record<string, import('../lib/refs.js').Ref>} Context  The root or an opened handle, with its refs (`me.profile`, `room.messages`).
 */
/**
 * A cero handle — a single writable database session attached to a swarm.
 */
export declare class Handle extends ReadyResource {
    /** @type {Identity} */
    identity: Identity;
    /** @type {Network} */
    network: Network;
    spec: import("../lib/spec.js").Spec;
    parent: Handle;
    local: import("../index.js").Local;
    /** @type {Mailbox} */
    mailbox: Mailbox;
    /** @private */
    _storage;
    /** @private */
    _discovery;
    /** @private */
    _dir;
    /** @private */
    _opts;
    /** @type {import('../extensions/index.js').Extension[]} */
    extensions: import('../extensions/index.js').Extension[];
    /** @private */
    _onerror;
    /** @type {Set<Handle> | null} */
    children: Set<Handle> | null;
    /** @private */
    _pending;
    /** @private */
    _ending;
    /** @private */
    _typeHooks;
    /** @private */
    _loading;
    /** @private */
    _joining;
    /** @private */
    _taking;
    /** @private */
    _looks;
    /** @private */
    _coreKeys;
    /** @private */
    _pruned;
    /** @private */
    _offJoins;
    /** @private */
    _departing;
    /** @private */
    _leaving;
    /** @private */
    _fileServer;
    /** @private */
    _blobs;
    /** @private */
    _epochBlobs;
    /** @private */
    _letGo;
    /** @private */
    _sus;
    /** @private */
    _owned;
    /** @private */
    _kept;
    /** @private */
    _arriving;
    /** @private */
    _refs;
    /** @private */
    _pruning;
    /** @private */
    _idle;
    /** @private */
    _tellings;
    /** @private */
    _waiting;
    /** @private */
    _waiters;
    /** @private */
    _telling;
    /** @private @type {Array<{ stamp: () => Promise<string | null>, tell: (child: Handle) => Promise<void> }> | null} */
    _tellers;
    /** @private */
    _retell;
    /** @private @type {import('../extensions/calls.js').Calls | null} */
    _calls;
    store: Database;
    /** @private */
    _pair;
    /** @private */
    _boot;
    /** @private */
    _bluetooth;
    /** @private */
    _live;
    /** @private */
    _ac;
    /** @private */
    _offs;
    _queued: {
        root: boolean;
        children: Set<any>;
    };
    _indexing: any;
    /** @param {HandleOpts} [opts] */
    constructor(opts?: HandleOpts);
    /**
     * An `AbortSignal` that fires when this handle closes.
     *
     * @returns {AbortSignal}
     */
    get signal(): AbortSignal;
    /** The top-most handle in the parent chain — itself for a root handle. */
    get root(): this;
    /** @private */
    private _onclose;
    /**
     * Lazily-built file server for this identity. Root-only — child handles
     * reach it through `this.root.fileServer`.
     *
     * @returns {FileServer}
     */
    get fileServer(): FileServer;
    /**
     * Lazily-built blob store for THIS handle's writing device, at the current rotation epoch.
     *
     * @returns {Blobs}
     */
    get blobs(): Blobs;
    /** The handle type of a child, null on the root. */
    get type(): string;
    /**
     * Canonical id: the identity id on the root, the database key on a handle.
     *
     * @returns {string | null}
     */
    get id(): string | null;
    /**
     * This device's id and name. `null` on a handle.
     *
     * @returns {{ id: string, name: string | null } | null}
     */
    get device(): {
        id: string;
        name: string | null;
    } | null;
    /** @private */
    private _open;
    /** @private */
    private _close;
    /**
     * Tie a destroyable resource (a `watch` stream, a timer, any `{ destroy }`) to this handle, so callers
     * don't track cleanup. Tied by a holder, it is destroyed once the last holder closes the handle; tied by
     * a `handle` listener as it runs, an extension's watch, it follows the handle for as long as it is open.
     *
     * @template {{ destroy?: Function, once?: Function }} T
     * @param {T} resource
     * @returns {T}
     */
    own<T extends {
        destroy?: Function;
        once?: Function;
    }>(resource: T): T;
    /** @private */
    private _disown;
    /** @private */
    private _link;
    /** @private */
    private _invite;
    /** @private */
    private _revoke;
    /** @private */
    private _answer;
    /** @private */
    private _rotate;
    /** @private */
    private _dial;
    /** @private */
    private _removed;
    /** @private */
    private _seat;
    /** @private */
    private _tx;
    /** @private */
    private _leave;
    /** @private */
    private _depart;
    /** @private */
    private _ousted;
    /**
     * One holder done with it: a child stays open for the others. With its last, what they tied to it ends and it
     * stays open, idle, so a reopen finds it as it is; the root keeps `keepOpen` of them (16 by default) and one more
     * closes the least recently used, on its own. The root closes at once, after any `cero.link` or `cero.restore` on
     * it: one still waiting stops, one taking its place finishes first.
     * @returns {Promise<void>}
     */
    close(): Promise<void>;
    /** @private one more holder: an idle handle is kept */
    private _hold;
    /**
     * Closed for every holder at once: pushed out past `keepOpen`, the parent closing, or the handle left for good.
     * @private
     */
    private _end;
    /** @private */
    private _suspend;
    /** @private */
    private _resume;
    /** @private */
    private _lifecycle;
    /** @private */
    private _active;
    /** @private */
    private _status;
    /** @private */
    private _onStatus;
    /** @private */
    private _nearby;
    /** @private */
    private _tell;
    /** @private */
    private _peers;
    /** @private */
    private _nameOf;
    /** @private */
    private _onRadio;
    /** @private */
    private _onTopics;
    /** @private */
    private _topics;
    /** @private */
    private _index;
    /** @private */
    private _seal;
    /** @private */
    private _follow;
    /** @private */
    private _put;
    /** @private */
    private _drop;
    /** @private */
    private _topic;
    /** @private */
    private _row;
    /** @private */
    private _receive;
    /** @private */
    private _phrase;
    /** @private */
    private _send;
    /** @private */
    private _inbox;
    /**
     * @param {Uint8Array} coreKey
     * @param {object} info
     * @returns {{ key: Uint8Array, encryptionKey: Uint8Array } | null}
     * @private
     */
    private _resolveCore;
    /** @private */
    private _baseBlobs;
    /** @private */
    private _makeBlobs;
    /**
     * Remember the blob-core key a file id points at so the file server can open the core.
     *
     * @param {string} id
     * @param {number} [stamp]
     * @returns {boolean}  False while no key serves the file, its row or its epoch not here yet: try again.
     * @private
     */
    private _registerBlobCore;
    /**
     * The bytes of a file this handle holds, fetched from a peer when this device lacks them.
     *
     * @param {string} id
     * @returns {Promise<Uint8Array>}
     * @private
     */
    private _bytes;
    /** @private */
    private _blobCoreKey;
    /**
     * Create a new child handle of `type`. Owner-flow — generates a fresh writer, adds it as a
     * writer + member, and registers the child on the parent's `handles` collection.
     *
     * @param {string} type
     * @param {CreateChildOpts} [opts]
     * @returns {Promise<Handle>}
     * @private
     */
    private _create;
    /**
     * Join a child handle by invite. The caller waits up to `timeout`; the join itself goes on
     * until it is admitted, denied or expired, across restarts, and the handle then arrives
     * with the `handle` event.
     *
     * @param {string} invite
     * @param {string} type
     * @param {JoinChildOpts} [opts]
     * @returns {Promise<Handle>}
     * @private
     */
    private _join;
    /** @private */
    private _left;
    /** @private */
    private _landed;
    /** @private */
    private _asked;
    /** @private */
    private _start;
    /** @private */
    private _run;
    /** @private */
    private _apart;
    /** @private */
    private _take;
    /** @private */
    private _passes;
    /** @private */
    private _look;
    /** @private */
    private _watch;
    /** @private */
    private _delPass;
    /** @private */
    private _spent;
    /** @private */
    private _cancel;
    /** @private */
    private _giveUp;
    /** @private */
    private _check;
    /** @private */
    private _takeBack;
    /** @private */
    private _retract;
    /** @private */
    private _announce;
    /** @private */
    private _forget;
    /** @private */
    private _stop;
    /** @private */
    private _quit;
    /** @private */
    private _ask;
    /** @private */
    private _stand;
    /** @private */
    private _over;
    /** @private */
    private _joined;
    /**
     * Open a joined handle with the keys its reply delivered, once this writer is admitted.
     *
     * @param {string} type
     * @param {import('@cero-base/core/pairing').JoinResult} reply
     * @returns {Promise<Handle>}
     * @private
     */
    private _enter;
    /** @private */
    private _sweep;
    /** @private */
    private _carryOn;
    /**
     * Get an open child by id, or re-open it. Concurrent calls for the same id share one
     * in-flight load, so the child is built — and `handle` emitted — exactly once.
     *
     * @param {string} type
     * @param {string} id
     * @returns {Promise<Handle>}
     * @private
     */
    private _load;
    /**
     * Reconstruct a child handle by id. Reuses the stored writer keypair if available; otherwise
     * stores a fresh one, and a device that may write claims its seat with it.
     *
     * @param {string} type
     * @param {string} id
     * @returns {Promise<Handle>}
     * @private
     */
    private _reopen;
    /** @private */
    private _room;
    /** @private */
    private _sleep;
    /** @private */
    private _wake;
    /** @private */
    private _adopt;
    /** @private */
    private _seats;
    /** @private */
    private _prune;
    /** @private */
    private _compare;
    /** @private */
    private _teach;
    /** @private */
    private _record;
    /** @private */
    private _mark;
    /** @private */
    private _unseat;
    /** @private */
    private _pruneAll;
    /** @private */
    private _tellClosed;
    /** @private */
    private _pass;
    /** @private */
    private _marked;
    /** @private */
    private _lists;
    /** @private */
    private _stamp;
    /** @private */
    private _tellOne;
    /** @private */
    private _wait;
    /** @private */
    private _turns;
    /** @private */
    private _tellRoom;
    /** @private */
    private _carry;
    /** @private */
    private _hookType;
    /** @private */
    private _serve;
    /** @private */
    private _reserve;
    /**
     * @param {string} id
     * @param {KeyPair | { publicKey: Uint8Array, secretKey: Uint8Array } | null} keyPair
     * @returns {Promise<void>}
     * @private
     */
    private _saveKeyPair;
    /**
     * @param {string} id
     * @returns {Promise<{ publicKey: Uint8Array, secretKey: Uint8Array } | null>}
     * @private
     */
    private _loadKeyPair;
}
