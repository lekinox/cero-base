export declare const chainOf: ({ key, proof }: {
    key: any;
    proof: any;
}) => any[];
export declare const linkOf: (proof: any) => any;
export declare const leftId: (memberId: any) => string;
export declare const toldId: (memberId: any) => string;
export declare const seatChain: (device: any) => any[];
/**
 * Refuses the op unless `ok`: a refusal discards the writer's batch on every peer.
 *
 * @param {unknown} allowed
 * @param {string} rule  The rule a refusal names.
 * @param {string} [message]
 */
export declare function must(allowed: unknown, rule: string, message?: string): void;
export declare const writerIdOf: (ctx: any) => any;
export declare function registerMembership(db: any, { add, load, save, pick, hooked, bump, versionOf }: {
    add: any;
    bump: any;
    hooked: any;
    load: any;
    pick: any;
    save: any;
    versionOf: any;
}): {
    author: (ctx: any) => Promise<any>;
    roleOf: (ctx: any) => Promise<any>;
    stands: (view: any, [identity, ...keys]: [any, ...any[]], telling: any) => Promise<boolean>;
};
