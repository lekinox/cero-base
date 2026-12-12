import { Pairing } from '@cero-base/core';
declare class Members extends Pairing {
    context: any;
    _looks: Map<any, any>;
    _watching: Set<any>;
    _turn: number;
    _listing: Promise<void>;
    constructor(ctx: any, opts: any);
    invite(opts: any): any;
    _inviteFrom({ from, ...opts }: {
        [x: string]: any;
        from: any;
    }): any;
    _inviteById(id: any, opts: any): any;
    takeInvites(): () => Promise<any[]>;
    _takeAll(look: any): Promise<void>;
    _look(id: any, passes: any, look: any): void;
    _watch(id: any, passes: any, signal: any, look: any): Promise<void>;
    _choose(id: any, left: any): Promise<any>;
    _read(id: any, { row, pass }: {
        pass: any;
        row: any;
    }, reader: any): Promise<"ended" | "live" | "over" | "unseen">;
    _used(row: any, pass: any): Promise<boolean>;
    _drop(row: any): Promise<void>;
}
declare function promised(ctx: any, id: any): Promise<any>;
declare function supportsAction(database: any, action: any): Promise<boolean>;
export { Members, promised, supportsAction };
