export type Bindings = {
    RTCPeerConnection: typeof RTCPeerConnection;
    MediaStream: typeof MediaStream;
};
export type Peer = {
    id: string;
    member: string;
    audio: boolean;
    video: boolean;
    sharing: boolean;
    connected: boolean;
    reconnecting: boolean;
};
export type Bridge = {
    self: Peer | null;
    peers: Array<{
        id: string;
        port: number;
    }>;
    signals: Array<{
        seq: number;
        id: string;
        port: number;
    } & Signal>;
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
};
/**
 * @typedef {object} Bindings  The WebRTC a line's media runs on: `react-native-webrtc`, or a window's own.
 * @property {typeof RTCPeerConnection} RTCPeerConnection
 * @property {typeof MediaStream} MediaStream
 *
 * @typedef {{ id: string, member: string, audio: boolean, video: boolean, sharing: boolean, connected: boolean, reconnecting: boolean }} Peer  A device on a call.
 *
 * @typedef {object} Bridge  The worker's side of a line: this device once its row is read, the local port of each other device, what each sent.
 * @property {Peer | null} self
 * @property {Array<{ id: string, port: number }>} peers
 * @property {Array<{ seq: number, id: string, port: number } & Signal>} signals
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
    update({ self, peers, signals }: Bridge): void;
    /**
     * What a device shows: its media only while connected, its screen only while its row shares one.
     *
     * @param {string} id
     * @param {boolean} sharing
     * @returns {{ stream: MediaStream | null, screen: MediaStream | null, connected: boolean }}
     */
    entry(id: string, sharing: boolean): {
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
