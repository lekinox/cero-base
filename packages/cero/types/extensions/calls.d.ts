/**
 * Calls in the app's handles: who is on one, ringing the members it names, the media between them,
 * and the verbs `dial`, `end`, `mute`, `share`, `unshare`, and `deny` on a ring. Every handle type has them, or the `types` named.
 * The rows change only through the actions it declares, under rules every device runs at apply.
 *
 * @param {{ types?: string[] }} [opts]
 * @returns {import('./index.js').Extension}
 */
declare function calls({ types }?: {
    types?: string[];
}): import('./index.js').Extension;
export { calls };
