export type Ref = import('./refs.js').Ref;
export type Line = import('../extensions/calls.js').Line;
export type HookContext = import('@cero-base/core/database').HookContext;
export type Context = import('../handle/index.js').Context | import('../rpc/client.js').Context;
export type Row = import('@cero-base/core/database').Row;
export type SingleResult = import('@cero-base/core/database').SingleResult;
export type ListResult = import('@cero-base/core/database').ListResult;
/**
 * Insert (or overwrite by id) a row on `ref`.
 *
 * @param {Ref} ref
 * @param {Row} row
 * @returns {Promise<SingleResult>}
 */
export declare function put(ref: Ref, row: Row): Promise<SingleResult>;
/**
 * Upsert a row on `ref` — merges with the existing row and preserves `createdAt`.
 *
 * @param {Ref} ref
 * @param {Row} row
 * @param {{ upsert?: boolean }} [opts]
 * @returns {Promise<SingleResult | null>}
 */
export declare function set(ref: Ref, row: Row, opts?: {
    upsert?: boolean;
}): Promise<SingleResult | null>;
/**
 * Delete a row by id (collection refs), or wipe the row (single refs).
 *
 * @param {Ref} ref
 * @param {string} [id]
 * @returns {Promise<void>}
 */
export declare function del(ref: Ref, id?: string): Promise<void>;
/**
 * Invoke an `action`-kind ref (a custom mutation declared in the schema).
 *
 * @param {Ref} ref
 * @param {Row} [d]
 * @returns {Promise<void>}
 */
export declare function call(ref: Ref, d?: Row): Promise<void>;
/**
 * Rule that runs before a write to `ref` lands, or before an action does: at apply, on every
 * peer, inside the op's transaction. Return `false` to refuse it: the writer's own call rejects
 * with `REFUSED`. `ctx` is
 * `{ op, name, row, existing, id, memberId, role, device, ts, get, put, set, del }`; mutate
 * `ctx.row` to rewrite what is stored. `op` is the op as it applies, so an upsert on a
 * collection is a `put`. The four operators on `ctx` read and write the handle as it stands at this
 * op, inside the transaction. Must be deterministic: read only `ctx`, never a clock or local
 * state. On a type ref (`me.room.notes`) it reaches every handle of the type before the handle
 * opens; register in an extension's `setup` to see every op the root applies too. The imported
 * operators throw inside a hook; use the ones on `ctx`. Not available over RPC.
 *
 * On `members`, removing someone or changing her rank is the rank's call by default: the writer
 * outranks whom she acts on, and `ctx.ranked` says whether she does. A rule there may return
 * `'grant'` to allow what rank alone refuses (a bare `true` grants nothing), or `false` to refuse
 * what it allows, and only a writer's grant counts. It is decided before anything moves. The
 * last owner is never removed nor demoted.
 *
 * @param {Ref} ref
 * @param {(ctx: HookContext) => unknown} fn
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {() => void}
 */
export declare function before(ref: Ref, fn: (ctx: HookContext) => unknown, opts?: {
    signal?: AbortSignal;
}): () => void;
/**
 * Rule that runs after a write to `ref` lands, at apply, on every peer, inside the op's
 * transaction. On an action it is what the action does. Write derived rows through `ctx.put` /
 * `ctx.set` / `ctx.del`; a throw refuses the whole op. Same `ctx`, determinism and reach as
 * `before`. Use `watch(ref)` instead to observe writes locally.
 *
 * @param {Ref} ref
 * @param {(ctx: HookContext) => unknown} fn
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {() => void}
 */
export declare function after(ref: Ref, fn: (ctx: HookContext) => unknown, opts?: {
    signal?: AbortSignal;
}): () => void;
/**
 * Read from `ref`. For data refs, dispatches to the underlying store.
 *
 * @param {Ref} ref
 * @param {string | Record<string, unknown>} [q]
 * @returns {Promise<SingleResult | ListResult>}
 */
export declare function get(ref: Ref, q?: string | Record<string, unknown>): Promise<SingleResult | ListResult>;
/**
 * Whether a handle has turned on a collection, a single or an action, or a field of one with
 * `field`. What a release holds back with `t.later` turns on once the handle's `status.version`
 * reaches the release that brought it; until then a write naming it fails with `UNSUPPORTED`.
 *
 * @param {Ref} ref  A ref of the root or of an open handle (`room.notes`).
 * @param {string} [field]
 * @returns {Promise<boolean>}
 */
export declare function supports(ref: Ref, field?: string): Promise<boolean>;
/**
 * Read a ref as it changes. Each item is what `get(ref, query)` returns now; a slow reader gets
 * only the newest. With `changes: true` in the query each item also carries `changes`, the
 * `{ prev, next }` rows that changed since the item before, so a slow reader gets fewer items,
 * never fewer changes, and `reset`, set on the first item, whose changes list every row with
 * `prev: null`.
 *
 * @param {Ref} ref
 * @param {string | Record<string, unknown> & { changes?: boolean }} [query]
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {import('streamx').Readable}
 */
export declare function watch(ref: Ref, query?: string | (Record<string, unknown> & {
    changes?: boolean;
}), opts?: {
    signal?: AbortSignal;
}): import('streamx').Readable;
/**
 * Open (or create / join / load) a child handle through a `handle`-kind ref.
 *
 * @param {Ref} ref
 * @param {string | { invite?: string, id?: string, name?: string } | undefined} [arg]
 * @returns {Promise<Context>}  The resolved child handle.
 */
export declare function open(ref: Ref, arg?: string | {
    invite?: string;
    id?: string;
    name?: string;
} | undefined): Promise<Context>;
/**
 * Mint an invite code into a handle. With `from`, a handle you and the member it is made `to` are
 * both in, nobody passes the code on: her devices find it in `from` while they have it open, join
 * on their own, and the handle shows up in her list. Taken back with `revoke`. With `from` it
 * rejects `DENIED` when you cannot write in `from`, `UNKNOWN` when she or none of her devices is in
 * `from`, `INVALID` when she is a member already or has one waiting.
 *
 * @param {Context} ctx
 * @param {import('@cero-base/core/pairing').InviteOpts & { from?: Context }} [opts]
 * @returns {Promise<string>}
 */
export declare function invite(ctx: Context, opts?: import('@cero-base/core/pairing').InviteOpts & {
    from?: Context;
}): Promise<string>;
/**
 * Kill an invite, for every member.
 *
 * @param {Context} ctx
 * @param {string} code  The code `invite` returned, or the id its `invites` row holds.
 * @returns {Promise<boolean>}  Whether it was live.
 */
export declare function revoke(ctx: Context, code: string): Promise<boolean>;
/**
 * Rotate a handle's key now: a new epoch sealed to its members, so one removed before it reads
 * nothing written after. Needs the remove permission. A removal by an admin or the owner rotates
 * it as it resolves; this is for any other time.
 *
 * @param {Context} ctx
 * @returns {Promise<{ epoch: number }>}
 */
export declare function rotate(ctx: Context): Promise<{
    epoch: number;
}>;
/**
 * Write atomically: every write `fn` makes through `tx`, the context it is handed, lands as one
 * batch, or none does. Reads through `tx` see the handle as it was before the batch. Not available
 * over RPC.
 *
 * @template T
 * @param {Context} ctx
 * @param {(tx: Context) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export declare function tx<T>(ctx: Context, fn: (tx: Context) => Promise<T>): Promise<T>;
/**
 * Let in a join waiting on a `confirm` invite. `role` is the invite's by default, never above it.
 *
 * @param {Context} ctx
 * @param {{ id: string }} request  A row of `ctx.requests`.
 * @param {{ role?: string }} [opts]
 * @returns {Promise<void>}
 */
export declare function accept(ctx: Context, request: {
    id: string;
}, { role }?: {
    role?: string;
}): Promise<void>;
/**
 * Turn away a join waiting on a `confirm` invite. The joiner's `open` rejects with `DENIED`. On a
 * ring of `me.local.rings`, turn down the room's call: it stops ringing your devices, and goes on
 * for the others unless every member it rang turned it down before anyone answered.
 *
 * @param {Context} ctx
 * @param {{ id: string }} request  A row of `ctx.requests`, or the room's ring.
 * @param {string} [reason]
 * @returns {Promise<void>}
 */
export declare function deny(ctx: Context, request: {
    id: string;
}, reason?: string): Promise<void>;
/**
 * Whether a member is out of a handle for good, as this device has seen it: `'removed'` by another
 * member, `'left'` on her own, or null while she is a member, never was one, or her going has not
 * reached this device. Someone let in again after is a member: null.
 *
 * @param {Context} ctx
 * @param {string} id  The member's id.
 * @returns {Promise<'removed' | 'left' | null>}
 */
export declare function removed(ctx: Context, id: string): Promise<'removed' | 'left' | null>;
/**
 * Quit a handle for good: its row reads `leaving`, then `left` once the handle holds it, and it closes.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export declare function leave(ctx: Context): Promise<void>;
/**
 * Stop using a context on this device; everything stays. Closing the root closes it all. On a line,
 * this device leaves the call: it goes on for the others, and ends with the last device on it.
 *
 * @param {Context | Line} ctx
 * @returns {Promise<void>}
 */
export declare function close(ctx: Context | Line): Promise<void>;
/**
 * Start a call in a room, ringing the members `to` names, every other member without it, or join
 * the call going there. The same room gives the same line until it closes. Needs the `calls()`
 * extension in the build: without it `INVALID`. `stream`, the camera and microphone, goes to every
 * device on the call where WebRTC runs, the UI.
 *
 * @param {Context} room
 * @param {{ to?: string[], stream?: MediaStream }} [opts]
 * @returns {Promise<Line>}
 */
export declare function dial(room: Context, opts?: {
    to?: string[];
    stream?: MediaStream;
}): Promise<Line>;
/**
 * Send a stream on a line where WebRTC runs: on `line` the camera and microphone, in place of the
 * ones before; on `line.screen` a screen, beside them. In a worker with no UI it does nothing.
 *
 * @param {Line | Ref} target  A line, or its `screen`.
 * @param {MediaStream} stream
 * @returns {Promise<void>}
 */
export declare function share(target: Line | Ref, stream: MediaStream): Promise<void>;
/**
 * Stop the stream `share` or `dial` sent on `line`, or the screen on `line.screen`. The app's tracks
 * stay as they are.
 *
 * @param {Line | Ref} target
 * @returns {Promise<void>}
 */
export declare function unshare(target: Line | Ref): Promise<void>;
/**
 * End a call for everyone on it: every line of it closes.
 *
 * @param {Line} line
 * @returns {Promise<void>}
 */
export declare function end(line: Line): Promise<void>;
/**
 * Pause a lane of a line, `line.audio` or `line.video`: every device on the call sees it.
 *
 * @param {Ref} lane
 * @returns {Promise<void>}
 */
export declare function mute(lane: Ref): Promise<void>;
/**
 * Turn a lane paused with `mute` back on.
 *
 * @param {Ref} lane
 * @returns {Promise<void>}
 */
export declare function unmute(lane: Ref): Promise<void>;
/**
 * Give up a join still waiting for an answer, for good: it is not resumed on the next boot.
 *
 * @param {Context} me
 * @param {string} code
 * @returns {Promise<boolean>}  Whether a join was waiting.
 */
export declare function cancel(me: Context, code: string): Promise<boolean>;
/**
 * The app goes to the background: networking, storage and the Bluetooth radio pause together,
 * and every context reports `status.suspended`. On `me` only.
 *
 * @param {Context} me
 * @returns {Promise<void>}
 */
export declare function suspend(me: Context): Promise<void>;
/**
 * The app is back in the foreground: everything `suspend` paused resumes. On `me` only.
 *
 * @param {Context} me
 * @returns {Promise<void>}
 */
export declare function resume(me: Context): Promise<void>;
/**
 * Mark a handle as the one in use: it ranks first on the swarm, searching and announcing. Handles are
 * otherwise ranked by their last update.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export declare function activate(ctx: Context): Promise<void>;
/**
 * Rank a handle last: it is on the swarm only while a slot is spare, until something lands in it.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export declare function deactivate(ctx: Context): Promise<void>;
/**
 * A push the platform delivered, as bytes: the handle it is about and the ref the write was on,
 * verified against this device's own data, or `null` for a forged one or one about no handle here.
 *
 * @param {Context} me
 * @param {Uint8Array} payload
 * @returns {Promise<{ id: string, type: string, name: string | null, newer: boolean, ref: string | null, row: object | null } | null>}
 */
export declare function receive(me: Context, payload: Uint8Array): Promise<{
    id: string;
    type: string;
    name: string | null;
    newer: boolean;
    ref: string | null;
    row: object | null;
} | null>;
/**
 * Send a value to an address, signed by this identity. Resolves once the outbox keeps it; it is
 * delivered in the background, from a mirror too when the owner is offline. `keep: false` erases
 * this device's copy once a device or a mirror stored it.
 *
 * @param {Context} me
 * @param {string} address  As `cero.address(secret)` gives it.
 * @param {unknown} data
 * @param {{ keep?: boolean }} [opts]
 * @returns {Promise<void>}
 */
export declare function send(me: Context, address: string, data: unknown, opts?: {
    keep?: boolean;
}): Promise<void>;
/**
 * Receive what is sent to the address `secret` owns, with its id and who sent it. A message stays
 * until `fn` resolves, and one it did not finish comes again on the next start, under the same id;
 * anything unsigned or signed for another address is dropped. `keep: false` erases each message
 * from this device once handled. Where cero runs only, not over RPC.
 *
 * @param {Context} me
 * @param {Uint8Array} secret
 * @param {(data: unknown, mail: { id: string, from: string, device: string }) => unknown} fn
 * @param {{ keep?: boolean }} [opts]
 * @returns {() => Promise<void>}  Stops receiving.
 */
export declare function inbox(me: Context, secret: Uint8Array, fn: (data: unknown, mail: {
    id: string;
    from: string;
    device: string;
}) => unknown, opts?: {
    keep?: boolean;
}): () => Promise<void>;
/**
 * Reveal the recovery phrase.
 *
 * @param {Context} me
 * @returns {Promise<string>}
 */
export declare function phrase(me: Context): Promise<string>;
/**
 * Turn the device's Bluetooth radio on or off, on `opts.topic` or else the default topic: the one
 * `cero()` opened with, or the channel's own. On, it links with the devices in range on the same
 * channel and topic, and everything syncs and joins over those links as over the internet.
 * Nothing is stored: the app sets it at every start.
 *
 * @param {Context} ctx
 * @param {boolean} on
 * @param {{ topic?: string }} [opts]
 * @returns {Promise<void>}
 */
export declare function nearby(ctx: Context, on: boolean, opts?: {
    topic?: string;
}): Promise<void>;
