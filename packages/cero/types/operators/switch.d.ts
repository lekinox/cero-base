export type Context = import('../lib/types.js').Context;
export type SwitchOpts = {
    phrase: string;
    invite?: never;
} | {
    invite: string;
    phrase?: never;
    onpairing?: (id: string) => void;
};
/**
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {{ phrase: string, invite?: never } | { invite: string, phrase?: never, onpairing?: (id: string) => void }} SwitchOpts
 */
export declare function credentials({ phrase, invite }: {
    invite: any;
    phrase: any;
}, required?: boolean): void;
/**
 * Replace the identity on this device. A successful switch deletes the previous local store.
 * A failed switch preserves it. The current identity's phrase returns the same root.
 *
 * @param {Context} me
 * @param {SwitchOpts} opts
 * @returns {Promise<import('../lib/types.js').Root>}
 */
export declare function change(me: Context, opts: SwitchOpts): Promise<import('../lib/types.js').Root>;
