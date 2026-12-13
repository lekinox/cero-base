export type SchemaDefs = import('@cero-base/core/schema').SchemaDefs;
export type SchemaInput = SchemaDefs & {
    local?: SchemaDefs;
};
export type BuildOpts = {
    /**
     * Namespace prefix for emitted schema ids. Defaults to `'cero'`.
     */
    ns?: string;
    /**
     * A module exporting `extensions`, resolved from `specDir`, or an array to also pass at runtime. Defaults to the bundled extensions. Use [] to disable them.
     */
    extensions?: string | import('../extensions/index.js').Extension[];
};
/**
 * @typedef {import('@cero-base/core/schema').SchemaDefs} SchemaDefs
 * @typedef {SchemaDefs & { local?: SchemaDefs }} SchemaInput
 *
 * @typedef {object} BuildOpts
 * @property {string} [ns]  Namespace prefix for emitted schema ids. Defaults to `'cero'`.
 * @property {string | import('../extensions/index.js').Extension[]} [extensions] A module exporting `extensions`, resolved from `specDir`, or an array to also pass at runtime. Defaults to the bundled extensions. Use [] to disable them.
 */
/**
 * Compile a cero schema into wire-level artifacts and write them to disk.
 *
 * @param {string} specDir          Output directory.
 * @param {SchemaInput} schema      The app's declarations.
 * @param {BuildOpts} [opts]
 * @returns {Promise<void>}
 */
export declare function build(specDir: string, schema: SchemaInput, { ns, extensions }?: BuildOpts): Promise<void>;
