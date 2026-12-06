export const SINGLE = 'single'
export const COLLECTION = 'collection'
export const HANDLE = 'handle'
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

// everything else in a query is an equality field; shared so both backends agree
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

// monotonic index per collection
export const COUNTERS = 'counters'
// the database's version, a counters row under a name no collection can take
export const VERSION = '_version'
// the build that applied the view: its database, rules, contract and the lowest version it
// skipped, counters rows under names no collection can take
export const BUILT = ['_db', '_rules', '_contract', '_skipped']
// a rotation is owed: someone taken out may hold the keys. A counters row under a name no
// collection can take
export const OWED = '_owed'
// rotation announcements
export const EPOCHS = 'epochs'
// removed members, with the last invite minted before their removal
export const REMOVALS = 'removals'
// joins turned away, until the joiner read why
export const REFUSALS = 'refusals'
// invites spent or revoked, until they expire
export const SPENT = 'spent'
// devices that asked for the keys they lack, until each closes its own
export const ASKS = 'owed'
// invites into other rooms, sealed to a member's devices, until one of them takes its own
export const PASSES = 'seats'
// what a room keeps of one
export const MAX_PASS = 64 * 1024
// hyperbee2 caches 4096 nodes a tree and a device opens a few trees a room: its inner nodes and a hot set fit in this
export const TREE_NODES = 256
// RocksDB's default memtable is 64 MB a column family: a device that writes little holds days of writes in memory
export const WRITE_BUFFER = 4 * 1024 * 1024
