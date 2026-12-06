/**
 * The rooms closed here that Cero opens on its own, `limit` at a time, in the order they came, one job of a room at a
 * time. A room already waiting runs the newest job given for it; one given a job as it runs runs again after. A job
 * reports its own failures.
 *
 * @param {number} limit
 */
export declare function turns(limit: number): {
    /** @param {string} key @param {() => Promise<unknown>} job */
    add(key: string, job: () => Promise<unknown>): void;
    /** @param {string} key */
    has: (key: string) => boolean;
    readonly size: number;
    pause(): void;
    resume(): void;
};
/**
 * Open a room closed here on its turn once another device's block lands in it: held until its view applied every
 * writer up to the length that signalled, then read onto its row by `root._readers` and closed again. A signal
 * names the room and nothing else. A room open here applies what lands on its own; one the app opens meanwhile stays
 * open for it.
 *
 * @param {import('./index.js').Handle} root
 * @returns {() => void}  Stops hearing.
 */
export declare function follow(root: import('./index.js').Handle): () => void;
