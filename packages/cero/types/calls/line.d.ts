import { Call } from '@cero-base/core/call';
import { Media } from './media.js';
import { Lanes } from './lanes.js';
declare const ghost: (row: any, now: any) => boolean;
declare class Line extends Lanes {
    refs: {
        _lanes: {
            kind: string;
        };
        _ports: {
            kind: string;
        };
        peers: {
            kind: string;
        };
        audio: {
            kind: string;
        };
        video: {
            kind: string;
        };
        screen: {
            kind: string;
        };
    };
    _calls: any;
    _shared: any;
    _device: any;
    _keys: Map<any, any>;
    _met: Set<any>;
    _signals: Map<any, any>;
    _seq: number;
    _levels: Map<any, any>;
    _soon: number;
    _late: boolean;
    _mine: {
        id: any;
        audio: any;
        video: any;
        screen: any;
    };
    _beat: number;
    _beating: boolean;
    _ghost: number;
    _sleeping: any;
    _closing: any;
    _updating: any;
    _key: any;
    _call: Call;
    _media: Media;
    _offs: (() => any)[];
    constructor(calls: any, shared: any, device: any, stream: any, keyPair: any);
    _start(stream: any, keyPair: any): void;
    _wired(webrtc: any, stream: any): Media;
    get(name: any): Promise<{
        data: any;
        total?: undefined;
        size?: undefined;
    } | {
        data: any;
        total: any;
        size: any;
    }>;
    close(): any;
    ring(to: any): Promise<void>;
    finish(): Promise<void>;
    held(): any;
    send(id: any, port: any, data: any): void;
    say(level: any): void;
    _flag(lane: any, on: any): Promise<void>;
    _drop(): any;
    _seat(): Promise<any>;
    _voice(key: any, level: any): void;
    _sound(): void;
    _shut(leave: any): Promise<void>;
    _rows(): Promise<{
        mine: any;
        others: any;
    }>;
    _entry({ id, member, audio, video, screen, key }: {
        audio: any;
        id: any;
        key: any;
        member: any;
        screen: any;
        video: any;
    }): {
        stream: MediaStream | null;
        screen: MediaStream | null;
        connected: boolean;
        id: any;
        member: any;
        audio: any;
        video: any;
        sharing: any;
        reconnecting: boolean;
        level: any;
    };
    _feed(): any[];
    _tell(): void;
    _moved(key: any): void;
    _heard(key: any, data: any): void;
    _update(): void;
    _hold(seats: any): void;
    _schedule(): void;
    _pulse(): Promise<void>;
    _report(err: any): void;
}
export { Line, ghost };
