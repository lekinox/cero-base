export type Context = import('../lib/types.js').Context;
export type InviteOpts = import('@cero-base/core/pairing').InviteOpts;
export declare function invite(ctx: Context, opts?: InviteOpts & {
    from?: never;
}): Promise<string>;
export declare function invite(ctx: Context, opts: InviteOpts & {
    from: Context | string;
    to: string;
}): Promise<string | null>;
