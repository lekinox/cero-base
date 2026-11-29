/** The lanes a mute names. */
export declare const LANES: string[];
export type Wire = {
    meta: {
        refs: Record<string, import('./spec.js').RefInfo>;
    };
    codec: {
        encodeRow: (type: string, row: unknown) => Uint8Array;
        decodeRow: (type: string, buf: Uint8Array) => unknown;
        encodeRows: (type: string, rows: unknown[]) => Uint8Array;
        decodeRows: (type: string, buf: Uint8Array) => unknown;
    };
};
/**
 * @typedef {object} Wire
 * @property {{ refs: Record<string, import('./spec.js').RefInfo> }} meta
 * @property {{
 *   encodeRow: (type: string, row: unknown) => Uint8Array,
 *   decodeRow: (type: string, buf: Uint8Array) => unknown,
 *   encodeRows: (type: string, rows: unknown[]) => Uint8Array,
 *   decodeRows: (type: string, buf: Uint8Array) => unknown
 * }} codec
 */
/**
 * What a line carries across RPC: its peers are computed on the device, so they cross as any value,
 * through the same get and watch a handle's refs use, and so does the port and the signals of each
 * device, which the UI's WebRTC reads.
 *
 * @type {Wire}
 */
export declare const wire: Wire;
