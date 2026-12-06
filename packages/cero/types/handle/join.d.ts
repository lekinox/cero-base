export declare const join: {
    /**
     * Join a child handle by invite. The caller waits up to `timeout`; the join itself goes on
     * until it is admitted, denied or expired, across restarts, and the handle then arrives
     * with the `handle` event.
     *
     * @param {string} invite
     * @param {string} type
     * @param {JoinChildOpts} [opts]
     * @returns {Promise<Handle>}
     * @private
     */
    _join(invite: string, type: string, { timeout }?: JoinChildOpts): Promise<Handle>;
    /** @private */
    _left(id: any): Promise<any>;
    /** @private */
    _landed(id: any, invite: any, join: any, stale: any): Promise<any>;
    /** @private */
    _asked(id: any, invite: any, writer: any): Promise<boolean>;
    /** @private */
    _start(invite: any, type: any, pass?: any): any;
    /** @private */
    _run(join: any, invite: any): Promise<any>;
    /** @private */
    _cancel(invite: any): Promise<boolean>;
    /** @private */
    _check(ask: any): Promise<any>;
    /** @private */
    _takeBack(ask: any): Promise<void>;
    /** @private */
    _retract({ id, type }: {
        id: any;
        type: any;
    }): Promise<void>;
    /** @private */
    _announce(type: any, { invite, publicKey, secretKey }: {
        invite: any;
        publicKey: any;
        secretKey: any;
    }): Promise<void>;
    /** @private */
    _forget(id: any, { publicKey, invite }: {
        invite: any;
        publicKey: any;
    }): Promise<void>;
    /** @private */
    _stop(join: any, end: any): void;
    /** @private */
    _ask(type: any, invite: any, given?: any): Promise<any>;
    /** @private */
    _stand(id: any, state: any, fields: any): Promise<void>;
    /** @private */
    _over(id: any, err: any, join: any): Promise<boolean>;
    /** @private */
    _joined(type: any, key: any): Promise<any>;
    /** @private */
    _sweep(): Promise<void>;
    /** @private */
    _carryOn(): Promise<void>;
};
export declare const SWEPT: string[];
export declare const keys: ({ encryptionKey, epochs }: {
    encryptionKey: any;
    epochs: any;
}) => {
    encryptionKey: any;
    epochs: Uint8Array<ArrayBufferLike>;
};
export declare function pickHandle(spec: any, type: any): any;
