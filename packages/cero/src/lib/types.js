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

export {}
