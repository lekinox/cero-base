/**
 * A push verified against the handle its topic names, read from that handle's `topics` row alone,
 * with the row it wrote when the block rode along and this device holds the handle's keys.
 *
 * @param {import('hypercore-storage')} storage
 * @param {import('../lib/spec.js').Spec} spec
 * @param {Uint8Array} payload
 * @param {import('@cero-base/core/storage').Storage} store  The root's local store, which keeps the `topics` rows.
 * @returns {Promise<{ id: string, type: string, name: string | null, newer: boolean, ref: string | null, row: object | null } | null>}
 */
export declare function read(storage: import('hypercore-storage'), spec: import('../lib/spec.js').Spec, payload: Uint8Array, store: import('@cero-base/core/storage').Storage): Promise<{
    id: string;
    type: string;
    name: string | null;
    newer: boolean;
    ref: string | null;
    row: object | null;
} | null>;
/**
 * A push the platform delivered while the app is dead, verified from its storage opened
 * read-only. `null` while the live app holds the storage, which shows the activity itself, and
 * for a push that is forged or about no handle here.
 *
 * @param {string} dir  The directory `cero()` opened.
 * @param {import('../lib/spec.js').Spec} spec
 * @param {Uint8Array} payload
 * @param {{ storageKey?: Uint8Array }} [opts]  The key `cero()` encrypts the local store with, if any.
 * @returns {Promise<{ id: string, type: string, name: string | null, newer: boolean, ref: string | null, row: object | null } | null>}
 */
export declare function receive(dir: string, spec: import('../lib/spec.js').Spec, payload: Uint8Array, { storageKey }?: {
    storageKey?: Uint8Array;
}): Promise<{
    id: string;
    type: string;
    name: string | null;
    newer: boolean;
    ref: string | null;
    row: object | null;
} | null>;
/**
 * The bare-kit push worker, a module's default export: for each push the OS hands it, one JSON
 * message, it verifies the push and, for one about new data on a handle this device holds, answers
 * with what the show handler returns, the notification `{ title, body }`, or `{}` for none. The
 * message carries `payload` (base64) as the notification brings it, and what the app's notification
 * extension adds: `storage`, the directory `cero()` opened, and `storageKey` (base64) when the app
 * encrypts its local store.
 *
 * @param {import('../lib/spec.js').Spec} spec
 * @param {(push: { id: string, type: string, name: string | null, newer: boolean, ref: string | null, row: object | null }) => { title: string, body: string } | null | undefined | Promise<{ title: string, body: string } | null | undefined>} show  The show handler: what to show for a verified push, as `cero.receive` would give it to the app.
 * @returns {(ipc: import('streamx').Duplex) => void}  The worker's `start`.
 */
export declare function push(spec: import('../lib/spec.js').Spec, show: (push: {
    id: string;
    type: string;
    name: string | null;
    newer: boolean;
    ref: string | null;
    row: object | null;
}) => {
    title: string;
    body: string;
} | null | undefined | Promise<{
    title: string;
    body: string;
} | null | undefined>): (ipc: import('streamx').Duplex) => void;
