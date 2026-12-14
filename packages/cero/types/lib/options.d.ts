/**
 * @param {import('../index.js').CeroOpts} input
 * @returns {import('../index.js').CeroOpts & { identity: { words: 12 | 24 }, pairing: { timeout: number }, handles: { idle: number } }}
 */
export declare function settings(input: import('../index.js').CeroOpts): import('../index.js').CeroOpts & {
    identity: {
        words: 12 | 24;
    };
    pairing: {
        timeout: number;
    };
    handles: {
        idle: number;
    };
};
