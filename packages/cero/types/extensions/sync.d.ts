/**
 * Mirror your `profile` onto your `member` row in every handle you're in, open or closed here.
 *
 * @param {{ fields?: Record<string, object> }} [opts]  Extra fields, as `t` types.
 * @returns {import('./index.js').Extension}
 */
declare function profileSync({ fields }?: {
    fields?: Record<string, object>;
}): import('./index.js').Extension;
/**
 * Mirror a child handle's `profile` (name + avatar) onto its row in the parent's `handles`
 * list — so a handle list shows names + avatars without opening each one.
 *
 * @param {{ fields?: Record<string, object> }} [opts]  Extra fields, as `t` types.
 * @returns {import('./index.js').Extension}
 */
declare function handleSync({ fields }?: {
    fields?: Record<string, object>;
}): import('./index.js').Extension;
declare function follow(ctx: any, ref: any, fn: any): () => void;
export { profileSync, handleSync, follow };
