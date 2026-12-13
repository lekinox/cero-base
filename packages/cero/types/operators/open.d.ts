export type Context = import('../lib/types.js').Context;
export type Ref = import('../lib/types.js').Ref;
export type OpenOpts = {
    name: string | null;
    id?: never;
    invite?: never;
} | {
    id: string;
    name?: never;
    invite?: never;
} | {
    invite: string;
    id?: never;
    name?: never;
};
/**
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {import('../lib/types.js').Ref} Ref
 * @typedef {{ name: string | null, id?: never, invite?: never } | { id: string, name?: never, invite?: never } | { invite: string, id?: never, name?: never }} OpenOpts
 */
export declare function selector(opts: any): {
    name: any;
} | {
    [x: string]: string;
    name?: undefined;
};
/**
 * Create with a name, reopen by id, or join by invite. A null name creates an unnamed space.
 *
 * @param {Ref} ref
 * @param {OpenOpts} opts
 * @returns {Promise<Context>}
 */
export declare function open({ ctx, name: type }: Ref, opts: OpenOpts): Promise<Context>;
