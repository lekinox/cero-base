import AbortController from 'bare-abort-controller';
declare class Lanes {
    id: any;
    closed: boolean;
    _abort: AbortController;
    _owned: Set<any>;
    _told: Set<any>;
    refs: {};
    constructor(id: any);
    get signal(): AbortController.AbortSignal;
    own(stream: any): any;
    watch(name: any, query: any): import("streamx").Readable<any>;
    lane(lane: any, on: any): Promise<void>;
    share(kind: any, stream: any): Promise<any>;
    _changed(): void;
    _ended(): void;
}
declare function media(stream: any): any;
declare function muted(stream: any): string[];
export { Lanes, media, muted };
