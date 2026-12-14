import { Call } from '@cero-base/core/call';
import { Lanes } from './lanes.js';
declare class Line extends Lanes {
    refs: {
        _lanes: {};
        _ports: {};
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
    _beating: boolean;
    _key: any;
    _call: Call;
    _sleeping: any;
    _offs: any[];
    _ghost: number;
    _updating: any;
    _beat: number;
    constructor(calls: any, shared: any, device: any, stream: any, keyPair: any);
    _start(stream: any, keyPair: any): void;
    get(name: any, query: any): Promise<import("@cero-base/core").SingleResult | {
        data: any;
        total?: undefined;
    } | {
        data: Record<string, unknown>[];
        total: number;
    }>;
    close(): any;
    ring(to: any): Promise<void>;
    finish(): Promise<void>;
    waitHeld(): any;
    send(id: any, port: any, data: any): void;
    say(level: any): void;
    _flag(lane: any, on: any): Promise<void>;
    _drop(): any;
    _self(): Promise<import("@cero-base/core").Row[] | import("@cero-base/core").Row>;
    _seat(): Promise<import("@cero-base/core").Row[] | import("@cero-base/core").Row>;
    _voice(key: any, level: any): void;
    _sound(): void;
    _shut(leave: any): Promise<void>;
    _rows(): Promise<{
        mine: any;
        others: any;
    }>;
    _entry({ id, memberId, audio, video, screen, key }: {
        audio: any;
        id: any;
        key: any;
        memberId: any;
        screen: any;
        video: any;
    }): {
        stream: MediaStream | null;
        screen: MediaStream | null;
        status: number;
        id: any;
        memberId: any;
        audio: any;
        video: any;
        sharing: any;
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
export { Line };
