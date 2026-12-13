import { CeroError } from '@cero-base/core/errors'
import { isOptions } from '@cero-base/core/utils'
import { reason } from './decline.js'
import { CALL_LANES } from '../lib/constants.js'
import { Lanes, media } from '../calls/lanes.js'

/**
 * @typedef {import('../lib/types.js').Context} Context
 * @typedef {import('../calls/line.js').Line & Record<'audio' | 'video' | 'screen' | 'peers' | 'call', Ref>} Line
 * @typedef {import('../lib/types.js').Ref} Ref
 */

/**
 * Start a call in a room, ringing the members `to` names, every other member without it, or join
 * the call going there. The same room gives the same line until it closes. Needs the `calls()`
 * extension in the build: without it `INVALID`. `stream`, the camera and microphone, goes to every
 * device on the call where WebRTC runs, the UI.
 *
 * @param {Context} ctx
 * @param {{ to?: string[], stream?: MediaStream }} [opts]
 * @returns {Promise<Line>}
 */
async function dial(ctx, opts = {}) {
  if (!isOptions(opts)) throw CeroError.INVALID('dial options are an object')
  if (opts.stream != null) media(opts.stream)
  const { calls } = ctx.entry.me.device
  if (!calls) throw CeroError.INVALID('dial needs the calls extension')
  return calls.dial(ctx, opts)
}

/**
 * End a call for everyone on it: every line of it closes.
 *
 * @param {Line} line
 * @returns {Promise<void>}
 */
function end(line) {
  return lined(line, 'end takes a line').finish()
}

/**
 * Send a stream on a line where WebRTC runs: on `line` the camera and microphone, in place of the
 * ones before; on `line.screen` a screen, beside them. In a worker with no UI it does nothing.
 *
 * @param {Line | Ref} given  A line, or its `screen`.
 * @param {MediaStream | null} stream  Pass null to stop sharing.
 * @returns {Promise<void>}
 */
function share(given, stream) {
  const screen = given?.name === 'screen'
  const line = lined(screen ? given.ctx : given, 'share takes a line or screen')
  return line.share(screen ? 'screen' : 'camera', stream === null ? null : media(stream))
}

/**
 * Leave the call on this device. Other participants can keep talking.
 * @param {Line} line
 * @returns {Promise<void>}
 */
function leave(line) {
  return lined(line, 'leave takes a line').close()
}

/**
 * Decline an incoming call using its row in me.local.rings.
 * @param {Context} ctx
 * @param {{ id: string, rungAt: number }} ring
 * @param {{ reason?: string }} [opts]
 * @returns {Promise<void>}
 */
async function decline(ctx, ring, opts) {
  const calls = ctx.entry.me.device.calls
  if (!calls || ring?.id !== ctx.id || typeof ring.rungAt !== 'number') {
    throw CeroError.INVALID('expected a matching ring')
  }
  return calls.deny(ctx, reason(opts))
}

/**
 * Pause a lane of a line, `line.audio` or `line.video`, or with `flag` false let it go on: every device on
 * the call sees it.
 *
 * @param {Ref} lane
 * @param {boolean} [flag]
 * @returns {Promise<void>}
 */
function mute(lane, flag = true) {
  const line = lined(CALL_LANES.includes(lane?.name) && lane.ctx, 'mute takes line.audio or video')
  return line.lane(lane.name, !flag)
}

const BRIDGE = {
  end,
  lane(line, name, on) {
    return lined(line).lane(name, on)
  },
  signal(line, id, port, data) {
    return lined(line).send(id, port, data)
  },
  level(line, loud) {
    return lined(line).say(loud)
  }
}

function lined(given, why = 'not a line') {
  if (!(given instanceof Lanes)) throw CeroError.INVALID(why)
  return given
}

export { dial, end, share, mute, leave, decline, BRIDGE }
