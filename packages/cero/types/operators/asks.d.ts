export declare function keepAsk(me: any, { id: handle, type, invite, publicKey, secretKey }: {
    id: any;
    invite: any;
    publicKey: any;
    secretKey: any;
    type: any;
}): Promise<void>;
export declare function cancelAsk(me: any, invite: any): Promise<boolean>;
export declare function settle(me: any): Promise<void>;
export declare function sweep(me: any): Promise<void>;
