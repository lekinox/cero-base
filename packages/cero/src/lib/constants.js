export const NS = 'cero'
export const COUNTERS = 'counters'
export const EPOCHS = 'epochs'
export const REMOVALS = 'removals'
export const REFUSALS = 'refusals'
export const SPENT = 'spent'
export const ASKS = 'owed'
export const PASSES = 'seats'

// RocksDB's default memtable is 64 MB a column family: a device that writes little holds days of writes in memory
export const WRITE_BUFFER = 4 * 1024 * 1024

// Writer-admission / pairing timeout (ms).
export const TIMEOUT = 30000

// How many handles nobody holds stay open for a reopen.
export const KEEP_OPEN = 16

// How long a room closed here, opened for what another device wrote there, waits with nothing applied (ms).
export const SERVED = 2000

// How many rooms closed here a device opens at once for what another device wrote there.
export const OPENS = 4

// How many passes left by one member a device looks at, at once.
export const LOOKS = 16

// How long a device going to the background waits for a peer to take its last write (ms).
export const HANDOFF = 2000
