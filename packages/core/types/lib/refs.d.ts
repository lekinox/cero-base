export type Ref = {
    name: string;
    kind: string;
    verb: string;
    col: string;
    meta: {
        kind?: string;
        verb?: string;
    };
};
/**
 * @typedef {{ name: string, kind: string, verb: string, col: string, meta: { kind?: string, verb?: string } }} Ref
 */
/**
 * @param {string} ns
 * @param {Record<string, { kind?: string, verb?: string }>} refs
 * @returns {Map<string, Ref>}
 */
export declare function buildRefs(ns: string, refs: Record<string, {
    kind?: string;
    verb?: string;
}>): Map<string, Ref>;
/**
 * @param {Map<string, Ref>} byName
 * @param {string} name
 * @returns {Ref}
 */
export declare function resolveRef(byName: Map<string, Ref>, name: string): Ref;
