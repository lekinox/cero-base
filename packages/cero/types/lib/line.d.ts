/** The lanes a mute names. */
export declare const LANES: string[];
export type Spec = import('./spec.js').Spec;
export type Wire = Pick<Spec, 'schema' | 'codec'> & {
    meta: {
        refs: Record<string, import('./spec.js').RefInfo>;
    };
};
/**
 * @typedef {import('./spec.js').Spec} Spec
 * @typedef {Pick<Spec, 'schema' | 'codec'> & { meta: { refs: Record<string, import('./spec.js').RefInfo> } }} Wire
 */
/**
 * What a line carries across RPC: its refs are computed on the device, and cross in the encodings
 * of its room's spec, through the same get and watch a handle's refs use.
 *
 * @param {Spec} spec  The room's.
 * @returns {Wire}
 */
export declare function wire({ meta, schema, codec }: Spec): Wire;
