/**
 * @typedef {'collection' | 'single' | 'action' | 'handle' | 'lane'} RefKind
 *
 * @typedef {object} Ref  A pointer to one table of a context, or to a type of handle: `me.profile`, `room.messages`, `me.room`.
 * @property {Context} ctx  The context it is on.
 * @property {string} name  Its name in the schema.
 * @property {RefKind} kind
 * @property {string | null} [type]  On a ref under a handle type (`me.room.notes`), that type.
 *
 * @typedef {object} ContextMembers
 * @property {string} id  A handle's id; on `me`, your identity's.
 * @property {string | null} [type]  A handle's type, as the schema names it.
 * @property {string | null} [name]  A handle's name.
 * @property {{ id: string, name: string | null }} [device]  On `me`: this device.
 * @property {Record<string, Ref>} [local]  On `me`: the tables kept on this device only.
 * @property {boolean} closed
 *
 * @typedef {ContextMembers & Record<string, Ref>} Context  You (`me`) or an open handle, with its refs (`me.profile`, `room.messages`).
 * @typedef {Context & Required<Pick<ContextMembers, 'device' | 'local'>>} Root  The identity on this device.
 * @typedef {Context} Handle  A context, under the name it had before.
 *
 * @typedef {import('@cero-base/core/database').Row} Row
 * @typedef {import('@cero-base/core/database').SingleResult} SingleResult
 * @typedef {import('@cero-base/core/database').ListResult & { limit: number | null, offset: number }} ListResult
 * @typedef {Record<string, unknown> & { limit?: number, offset?: number, total?: boolean, reverse?: boolean, status?: number | readonly number[] }} Query
 * @typedef {import('@cero-base/core/database').HookContext} HookContext
 */
export type RefKind = 'collection' | 'single' | 'action' | 'handle' | 'lane';
export type Ref = {
    /**
     * The context it is on.
     */
    ctx: Context;
    /**
     * Its name in the schema.
     */
    name: string;
    kind: RefKind;
    /**
     * On a ref under a handle type (`me.room.notes`), that type.
     */
    type?: string | null;
};
export type ContextMembers = {
    /**
     * A handle's id; on `me`, your identity's.
     */
    id: string;
    /**
     * A handle's type, as the schema names it.
     */
    type?: string | null;
    /**
     * A handle's name.
     */
    name?: string | null;
    /**
     * On `me`: this device.
     */
    device?: {
        id: string;
        name: string | null;
    };
    /**
     * On `me`: the tables kept on this device only.
     */
    local?: Record<string, Ref>;
    closed: boolean;
};
export type Context = ContextMembers & Record<string, Ref>;
export type Root = Context & Required<Pick<ContextMembers, 'device' | 'local'>>;
export type Handle = Context;
export type Row = import('@cero-base/core/database').Row;
export type SingleResult = import('@cero-base/core/database').SingleResult;
export type ListResult = import('@cero-base/core/database').ListResult & {
    limit: number | null;
    offset: number;
};
export type Query = Record<string, unknown> & {
    limit?: number;
    offset?: number;
    total?: boolean;
    reverse?: boolean;
    status?: number | readonly number[];
};
export type HookContext = import('@cero-base/core/database').HookContext;
export {};
