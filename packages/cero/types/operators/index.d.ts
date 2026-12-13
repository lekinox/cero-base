export * from './shared.js';
declare const change: typeof import("./switch.js").change;
export { change as switch };
/**
 * Remove this device and erase its local data. The last device cannot be erased.
 *
 * @param {import('../lib/types.js').Root['device']} device  The current me.device.
 * @returns {Promise<void>}
 */
export declare function erase(device: import('../lib/types.js').Root['device']): Promise<void>;
