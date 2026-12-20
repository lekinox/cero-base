/** The highest level a device says. */
export declare const LOUDEST: number;
/**
 * How long a connection may stay unconnected before the side that offers starts it over: from its
 * offer, and from a drop. A lost offer or answer heals at the first. How often this device's
 * microphone is read, and how long its level stays at 1 after its last loud reading.
 */
export declare const DURATIONS: {
    deadline: number;
    grace: number;
    sample: number;
    hold: number;
};
export type Bindings = {
    RTCPeerConnection: typeof RTCPeerConnection;
    MediaStream: typeof MediaStream;
};
export type Bridge = {
    self: {
        id: string;
        audio: boolean;
        video: boolean;
        screen: boolean;
    } | null;
    peers: Array<{
        id: string;
        port: number;
        seq?: number;
        type?: Signal['type'];
        sdp?: string;
    }>;
};
export type Signal = {
    type: 'offer' | 'answer';
    sdp: string;
};
export type Conn = {
    id: string;
    port: number;
    pc: RTCPeerConnection;
    offerer: boolean;
    lanes: RTCRtpTransceiver[] | null;
    /**
     * A description from the other side reached it.
     */
    heard: boolean;
    streams: {
        stream: MediaStream;
        screen: MediaStream;
    } | null;
    closed: boolean;
    turn: Promise<void> | null;
    /**
     * When the side that offers starts it over, unless connected by then.
     */
    timer: ReturnType<typeof setTimeout> | null;
};
/**
 * @typedef {object} Bindings  The WebRTC a line's media runs on: `react-native-webrtc`, or a window's own.
 * @property {typeof RTCPeerConnection} RTCPeerConnection
 * @property {typeof MediaStream} MediaStream
 *
 * @typedef {object} Bridge  The worker's side of a line: this device's lanes once its row is read, and the local port of each other device with the description it sent last.
 * @property {{ id: string, audio: boolean, video: boolean, screen: boolean } | null} self
 * @property {Array<{ id: string, port: number, seq?: number, type?: Signal['type'], sdp?: string }>} peers
 *
 * @typedef {{ type: 'offer' | 'answer', sdp: string }} Signal  A WebRTC description.
 *
 * @typedef {object} Conn
 * @property {string} id
 * @property {number} port
 * @property {RTCPeerConnection} pc
 * @property {boolean} offerer
 * @property {RTCRtpTransceiver[] | null} lanes
 * @property {boolean} heard  A description from the other side reached it.
 * @property {{ stream: MediaStream, screen: MediaStream } | null} streams
 * @property {boolean} closed
 * @property {Promise<void> | null} turn
 * @property {ReturnType<typeof setTimeout> | null} timer  When the side that offers starts it over, unless connected by then.
 */
/**
 * The bindings to run on: the ones given, else the window's.
 *
 * @param {Bindings | null} [webrtc]
 * @returns {Bindings | null}
 */
export declare function bindings(webrtc?: Bindings | null): Bindings | null;
/**
 * A line's WebRTC: one connection per device on the call, its media through the worker's local port
 * for that device, so no ICE server is needed.
 */
export declare class Media {
    webrtc: Bindings;
    /** @type {MediaStream | null} The camera and microphone. */
    camera: MediaStream | null;
    /** @type {MediaStream | null} */
    screen: MediaStream | null;
    _muted: {
        audio: boolean;
        video: boolean;
    };
    closed: boolean;
    /** @private */
    private _send;
    /** @private */
    private _onchange;
    /** @private */
    private _onerror;
    /** @private */
    private _onlevel;
    /** @private */
    private _self;
    /** @private @type {Map<string, number>} */
    private _taken;
    /** @private @type {Bridge['self']} */
    private _row;
    /** @private @type {Map<string, Conn>} */
    private _conns;
    /** @private */
    private _level;
    /** @private */
    private _round;
    /** @private */
    private _loud;
    /** @private @type {{ energy: number, duration: number } | null} */
    private _last;
    /** @private @type {ReturnType<typeof setTimeout> | null} */
    private _sampling;
    /**
     * @param {Bindings} webrtc
     * @param {{ send: (id: string, port: number, data: Signal) => void, onchange: () => void, onerror: (err: Error) => void, onlevel: (level: number) => void }} opts  `send` a signal to the device on `port`; `onlevel` when how loud this device speaks moves, from 0 to 3.
     */
    constructor(webrtc: Bindings, { send, onchange, onerror, onlevel }: {
        send: (id: string, port: number, data: Signal) => void;
        onchange: () => void;
        onerror: (err: Error) => void;
        onlevel: (level: number) => void;
    });
    /**
     * Take the worker's side as it is now: a new port rebuilds that device's connection, and the
     * description a device sent last is applied once.
     *
     * @param {Bridge} bridge
     * @returns {void}
     */
    update({ self, peers }: Bridge): void;
    /**
     * What a device shows: its media only while connected, its screen only while its row shares one.
     *
     * @param {string} id
     * @param {boolean} sharing
     * @param {number} link  The worker's connection to this device.
     * @returns {{ stream: MediaStream | null, screen: MediaStream | null, status: number }}
     */
    entry(id: string, sharing: boolean, link: number): {
        stream: MediaStream | null;
        screen: MediaStream | null;
        status: number;
    };
    /** @param {MediaStream | null} stream  The camera and microphone, or none. */
    share(stream: MediaStream | null): void;
    /** @param {MediaStream | null} stream  A screen, or none. */
    present(stream: MediaStream | null): void;
    /**
     * @param {'audio' | 'video'} lane
     * @param {boolean} on
     */
    lane(lane: 'audio' | 'video', on: boolean): void;
    close(): void;
    /** @private */
    private _open;
    /** @private */
    private _route;
    /** @private */
    private _take;
    /** @private */
    private _describe;
    /** @private */
    private _attach;
    /** @private */
    private _track;
    /** @private */
    private _due;
    /** @private */
    private _state;
    /** @private */
    private _listen;
    /** @private */
    private _source;
    /** @private */
    private _hear;
    /** @private */
    private _say;
    /** @private */
    private _turn;
    /** @private */
    private _drop;
}
