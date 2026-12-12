declare function seal(identity: any, to: any, value: any): Uint8Array<ArrayBufferLike>;
declare function unseal(to: any, bytes: any): {
    value: unknown;
    id: string;
    from: any;
    device: any;
};
declare class Mail {
    mailbox: any;
    constructor(mailbox: any);
    static getAddress(secret: any): any;
    send(identity: any, address: any, value: any, { keep }?: {
        keep?: boolean;
    }): Promise<any>;
    inbox(secret: any, fn: any, { keep }?: {
        keep?: boolean;
    }): () => any;
}
export { Mail, seal, unseal };
