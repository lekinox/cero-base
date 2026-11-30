/** The lanes a mute names. */
export const LANES = ['audio', 'video']

/**
 * The lanes a stream starts off: a kind it has no track of turned on. With no stream, none: what
 * a device with no WebRTC says of its lanes is its own.
 *
 * @param {MediaStream | null} stream
 * @returns {string[]}
 */
export function muted(stream) {
  if (!stream) return []
  const tracks = { audio: stream.getAudioTracks(), video: stream.getVideoTracks() }
  return LANES.filter((lane) => !tracks[lane].some((track) => track.enabled))
}

const REFS = {
  peers: { kind: 'collection', type: 'line-peer' },
  _lanes: { kind: 'single', type: 'line-lanes' },
  _ports: { kind: 'collection', type: 'line-port' }
}

/**
 * @typedef {import('./spec.js').Spec} Spec
 * @typedef {Pick<Spec, 'schema' | 'codec'> & { meta: { refs: Record<string, import('./spec.js').RefInfo> } }} Wire
 */

/**
 * What a line carries across RPC: its refs are computed on the device, and cross in the encodings
 * of its room's spec, through the same get and watch a handle's refs use.
 *
 * @param {Spec} spec  The room's.
 * @returns {Wire}
 */
export function wire({ meta, schema, codec }) {
  const refs = {}
  for (const [name, { kind, type }] of Object.entries(REFS)) {
    refs[name] = { kind, live: true, schema: `@${meta.ns}/${type}` }
  }
  return { meta: { refs }, schema, codec }
}
