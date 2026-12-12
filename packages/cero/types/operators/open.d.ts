export type Context = import('../lib/types.js').Context;
export type Ref = import('../lib/types.js').Ref;
/**
 * Open (or create / join / load) a child handle through a `handle`-kind ref.
 *
 * @param {Ref} ref
 * @param {string | { invite?: string, id?: string, name?: string } | undefined} [given]
 * @returns {Promise<Context>}  The resolved child handle.
 */
export declare function open({ ctx, name: type }: Ref, given?: string | {
    invite?: string;
    id?: string;
    name?: string;
} | undefined): Promise<Context>;
