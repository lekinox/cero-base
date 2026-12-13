export type HookContext = import('../lib/types.js').HookContext;
export type Ref = import('../lib/types.js').Ref;
export type Rule = (op: HookContext, ctx: import('../lib/types.js').Context) => unknown;
/**
 * @typedef {import('../lib/types.js').HookContext} HookContext
 * @typedef {import('../lib/types.js').Ref} Ref
 * @typedef {(op: HookContext, ctx: import('../lib/types.js').Context) => unknown} Rule
 */
/**
 * Apply deterministic rules on every peer inside each write. A before rule may edit
 * `op.row` or return false to refuse the write. An after rule may write related rows
 * through `op.put`, `op.set` or `op.del`. A throw rolls back the whole operation.
 * On an action the after rule implements it. Register rules in an extension's setup
 * so they also run during replay. Use a type ref to cover every room of that type.
 * On members, a before rule may return 'grant' to override rank for a writer.
 * It cannot remove or demote the last owner. Use watch for local effects.
 *
 * @param {Ref} ref
 * @param {{ before: Rule, after?: Rule } | { before?: Rule, after: Rule }} rules
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {() => void} Remove both rules.
 */
export declare function hook(ref: Ref, rules: {
    before: Rule;
    after?: Rule;
} | {
    before?: Rule;
    after: Rule;
}, { signal }?: {
    signal?: AbortSignal;
}): () => void;
