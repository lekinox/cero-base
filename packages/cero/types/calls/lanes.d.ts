import AbortController from 'bare-abort-controller';
import { Media } from './media.js';
import { Live } from '../lib/changes.js';
declare class Lanes extends Live {
    id: any;
    closed: boolean;
    _abort: AbortController;
    _owned: Set<any>;
    refs: {};
    _media: Media;
    constructor(id: any);
    get signal(): AbortController.AbortSignal;
    own(stream: any): any;
    _wire(webrtc: any, stream: any, events: any): void;
    lane(lane: any, on: any): Promise<void>;
    share(kind: any, stream: any): Promise<void>;
    _ended(): void;
}
declare function media(stream: any): any;
declare function muted(stream: any): string[];
export { Lanes, media, muted };
