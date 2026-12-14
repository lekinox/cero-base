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

export const SINGLE = 'single'
export const COLLECTION = 'collection'
export const ACTION = 'action'

export const ROCKS = 'rocks'
export const BEE = 'bee'

export const OWNER = 'owner'
export const ADMIN = 'admin'
export const MEMBER = 'member'
export const READER = 'reader'

export const WRITE = 'write'
export const INVITE = 'invite'
export const REMOVE = 'remove'
export const ASSIGN = 'assign'

export const ROLE_PERMS = {
  [OWNER]: ['*'],
  [ADMIN]: [WRITE, INVITE, REMOVE, ASSIGN],
  [MEMBER]: [WRITE, INVITE],
  [READER]: []
}

export const RANK = { [OWNER]: 3, [ADMIN]: 2, [MEMBER]: 1, [READER]: 0 }

export const NAMESPACE = 'cero'

export const QUERY_RESERVED = new Set([
  'gt',
  'gte',
  'lt',
  'lte',
  'limit',
  'reverse',
  'search',
  'fields',
  'total'
])

export const COUNTERS = 'counters'
export const VERSION = '_version'
export const BUILT = ['_db', '_rules', '_contract', '_skipped']
export const OWED = '_owed'
export const EPOCHS = 'epochs'
export const REMOVALS = 'removals'
export const REFUSALS = 'refusals'
export const SPENT = 'spent'
export const ASKS = 'owed'
export const PASSES = 'seats'
export const MAX_PASS = 64 * 1024
export const MAX_AGE = 30 * 24 * 60 * 60 * 1000
export const WRITE_BUFFER = 4 * 1024 * 1024
