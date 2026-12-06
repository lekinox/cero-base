export declare const invites: {
    /** @private */
    _invite(opts?: {}): Promise<any>;
    /** @private */
    _revoke(invite: any): Promise<any>;
    /** @private */
    _answer(id: any, { accept, role, reason }: {
        accept: any;
        reason: any;
        role: any;
    }): Promise<any>;
    /** @private */
    _serve(child: any): void;
    /** @private */
    _reserve(): Promise<void>;
    /** @private */
    _apart(type: any, { key, encryptionKey, epochs }: {
        encryptionKey: any;
        epochs: any;
        key: any;
    }, keyPair: any): any;
    /** @private */
    _take(join: any, invite: any, signal: any): Promise<any>;
    /** @private */
    _passes(from: any): Promise<void>;
    /** @private */
    _look(from: any, id: any, passes: any): void;
    /** @private */
    _watch(from: any, id: any, passes: any, look: any): Promise<void>;
    /** @private */
    _delPass(from: any, row: any): Promise<void>;
    /** @private */
    _spent(from: any, row: any, pass: any): Promise<boolean>;
};
export declare function promised(db: any, identity: any): Promise<any>;
export declare function randomNs(): any;
