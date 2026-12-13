import b4a from 'b4a'

/** Stable public codes for row filters and snapshots. Zero is a valid status. */
export const STATUS = Object.freeze({
  CONNECTING: 0,
  CONNECTED: 1,
  RECONNECTING: 2,
  RINGING: 3,
  ANSWERED: 4,
  ENDED: 5,
  MISSED: 6,
  ASKING: 7,
  ADMITTED: 8,
  JOINING: 9,
  IN: 10,
  LEAVING: 11,
  LEFT: 12,
  REMOVED: 13,
  DENIED: 14,
  EXPIRED: 15,
  CANCELLED: 16,
  OFF: 17,
  ON: 18,
  WAITING: 19,
  STARTING: 20,
  UNAUTHORIZED: 21,
  UNSUPPORTED: 22
})

export const NS = 'cero'
export const COUNTERS = 'counters'
export const EPOCHS = 'epochs'
export const REMOVALS = 'removals'
export const REFUSALS = 'refusals'
export const SPENT = 'spent'
export const ASKS = 'owed'
export const PASSES = 'seats'
export const PASS_LOOKS = 16

export const ME = 'me'
export const TASKS_TABLE = 'pending-tasks'
export const TOPICS_TABLE = 'topics'

export const ACTION_REVOKE = 'revoke'
export const ACTION_ADD_FILE = 'add-file'

export const MAIL_PROOF = b4a.from('cero/mail')
export const DEVICE_PROOF = b4a.from('cero/device')
export const NEARBY_PROTOCOL = 'cero/info'
export const PULSE_NAMESPACE = 'cero/bump'

export const SWAP_NEXT = 'main.next'
export const SWAP_OLD = 'main.old'
export const SUSPEND_HANDOFF = 2000
export const JOIN_WAIT = 30000
export const JOIN_ENDS = { DENIED: STATUS.DENIED, EXPIRED: STATUS.EXPIRED }
export const WAITS = { carry: 30000, close: 10000, file: 30000 }
export const FILE_UNSERVED = '\n'
export const ENDED_KEPT = 2 * 24 * 60 * 60 * 1000
export const SYNC_WAIT = 2000
export const SYNCS_AT_ONCE = 4

export const PULSE_SYNCS_AT_ONCE = 4
export const PULSE_LANDING_WAIT = 10000
export const PULSE_SAVE_PACE = 1000
export const PULSE_TELL_PACE = 100
export const PULSE_DIRECT = 5000
export const PULSE_UNSURE = 30000
export const PULSE_REPLAYED = 32

export const CALL_LANES = ['audio', 'video']
export const CALL_FLAGS = [...CALL_LANES, 'screen']
export const CALL_DURATIONS = {
  beat: 300000,
  ghost: 660000,
  ring: 45000,
  fresh: 120000,
  quit: 1500
}

export const CLIENT = Symbol('cero.client')

export const RPC_VERBS = [
  ...['get', 'put', 'set', 'del', 'call', 'supports'],
  ...['open', 'close', 'suspend', 'resume', 'activate', 'discover'],
  ...['invite', 'accept', 'decline', 'revoke', 'cancel', 'leave', 'erase', 'rotate'],
  ...['reveal', 'send', 'verify'],
  ...['dial', 'declineCall', 'end', 'lane', 'signal', 'level']
]
export const HANDLE_ENDED = [
  STATUS.LEFT,
  STATUS.REMOVED,
  STATUS.DENIED,
  STATUS.EXPIRED,
  STATUS.CANCELLED
]
