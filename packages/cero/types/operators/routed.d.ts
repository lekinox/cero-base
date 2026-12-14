import * as worker from './worker.js';
export declare const ROUTES: typeof worker;
/**
 * Bind the names in a built spec. Each call uses the supplied context's own worker or store.
 * @param {import('../lib/spec.js').Spec} spec
 * @returns {import('../lib/spec.js').Operators}
 */
export declare function operatorsOf({ meta }: import('../lib/spec.js').Spec): import('../lib/spec.js').Operators;
export declare function run(ctx: any, name: any, ...args: any[]): Promise<any>;
