export type Bindings = {
    RTCPeerConnection: typeof RTCPeerConnection;
    MediaStream: typeof MediaStream;
};
export type Bridge = {
    self: string;
    lanes: {
        audio: boolean;
        video: boolean;
    } | null;
    peers: Array<{
        id: string;
        port: number;
    }>;
    signals: Array<{
        seq: number;
        id: string;
        port: number;
        data: Signal;
    }>;
};
export type Signal = {
    description?: {
        type: string;
        sdp: string;
    };
    screen?: boolean;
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
    /**
     * The other side shares a screen.
     */
    sharing: boolean;
    closed: boolean;
    turn: Promise<void> | null;
};
/**
 * @typedef {object} Bindings  The WebRTC a line's media runs on: `react-native-webrtc`, or a window's own.
 * @property {typeof RTCPeerConnection} RTCPeerConnection
 * @property {typeof MediaStream} MediaStream
 *
 * @typedef {object} Bridge  The worker's side of a line: this device and its own row's flags, the local port of each other device, what each sent.
 * @property {string} self
 * @property {{ audio: boolean, video: boolean } | null} lanes
 * @property {Array<{ id: string, port: number }>} peers
 * @property {Array<{ seq: number, id: string, port: number, data: Signal }>} signals
 *
 * @typedef {{ description?: { type: string, sdp: string }, screen?: boolean }} Signal
 *
 * @typedef {object} Conn
 * @property {string} id
 * @property {number} port
 * @property {RTCPeerConnection} pc
 * @property {boolean} offerer
 * @property {RTCRtpTransceiver[] | null} lanes
 * @property {boolean} heard  A description from the other side reached it.
 * @property {{ stream: MediaStream, screen: MediaStream } | null} streams
 * @property {boolean} sharing  The other side shares a screen.
 * @property {boolean} closed
 * @property {Promise<void> | null} turn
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
    muted: {
        audio: boolean;
        video: boolean;
    };
    closed: boolean;
    /** @private */
    _send;
    /** @private */
    _onchange;
    /** @private */
    _onerror;
    /** @private */
    _self;
    /** @private */
    _seq;
    /** @private */
    _settled;
    /** @private @type {Map<string, Conn>} */
    _conns;
    /**
     * @param {Bindings} webrtc
     * @param {{ send: (id: string, port: number, data: Signal) => void, onchange: () => void, onerror: (err: Error) => void }} opts  `send` a signal to the device on `port`.
     */
    constructor(webrtc: Bindings, { send, onchange, onerror }: {
        send: (id: string, port: number, data: Signal) => void;
        onchange: () => void;
        onerror: (err: Error) => void;
    });
    /**
     * Take the worker's side as it is now: a new port rebuilds that device's connection, and the
     * signals not taken yet are applied in order. The worker keeps only those of each current port.
     *
     * @param {Bridge} bridge
     * @returns {void}
     */
    update({ self, lanes, peers, signals }: Bridge): void;
    /**
     * What a device shows: its media only while connected.
     *
     * @param {string} id
     * @returns {{ stream: MediaStream | null, screen: MediaStream | null, connected: boolean }}
     */
    entry(id: string): {
        stream: MediaStream | null;
        screen: MediaStream | null;
        connected: boolean;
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
    private _signal;
    /** @private */
    private _attach;
    /** @private */
    private _track;
    /** @private */
    private _state;
    /** @private */
    private _turn;
    /** @private */
    private _drop;
}
