// Internal envelope types for @cero-base/core primitives.
// Edit this file then run `npm run build` to regenerate src/lib/spec/; delete it first to drop a type.

export const NS = 'cero'

export const types = [
  // A node in a writer's core: the join links the node that added its invite.
  {
    name: 'link',
    compact: true,
    fields: [
      { name: 'key', type: 'fixed32', required: true },
      { name: 'length', type: 'uint', required: true }
    ]
  },
  // Pairing invite, z32-encoded as the wire form: the room, its address and the seed that proves it,
  // and the stamp its record was written with, which its joins take.
  {
    name: 'invite',
    compact: false,
    fields: [
      { name: 'version', type: 'uint', required: true },
      { name: 'expires', type: 'uint', required: true },
      { name: 'key', type: 'fixed32', required: true },
      { name: 'address', type: 'fixed32', required: true },
      { name: 'seed', type: 'fixed32', required: true },
      { name: 'link', type: '@cero/link', required: true },
      { name: 'data', type: 'buffer', required: false },
      { name: 'stamp', type: 'uint', required: false },
      // the address is the invite's own, not the room's: its join names it, its answers are tagged
      { name: 'own', type: 'bool', required: false }
    ]
  },
  // Pairing join — sealed to the room's address, in the joiner's own writer core. `signature` is
  // the invite's over that writer, `proof` the joiner device's over the join, chained to its identity.
  {
    name: 'join',
    compact: false,
    fields: [
      { name: 'invite', type: 'fixed32', required: true },
      { name: 'reply', type: 'fixed32', required: true },
      { name: 'signature', type: 'fixed64', required: true },
      { name: 'proof', type: 'buffer', required: true },
      { name: 'ts', type: 'uint', required: false }
    ]
  },
  // One encryption epoch a new member needs to read the history before it joined.
  {
    name: 'epoch',
    compact: true,
    fields: [
      { name: 'epoch', type: 'uint', required: true },
      { name: 'stamp', type: 'uint', required: true },
      { name: 'entropy', type: 'fixed32', required: true }
    ]
  },
  // Pairing confirm/deny response — sealed to the joiner's reply address.
  {
    name: 'confirm',
    compact: false,
    fields: [
      { name: 'status', type: 'uint', required: true }, // 0 = confirm, 1 = deny
      { name: 'reason', type: 'string', required: false },
      { name: 'key', type: 'fixed32', required: false },
      { name: 'encryptionKey', type: 'buffer', required: false },
      { name: 'epochs', type: '@cero/epoch', required: false, array: true },
      // a device admitted under a member: its chain to the identity, as the accepter wrote it
      { name: 'proof', type: 'buffer', required: false }
    ]
  },
  // What a pass seals to each device it is for: an invite into a room and the keys that read it,
  // so the device joins with them in hand. `data` is the sealer's own.
  {
    name: 'pass',
    compact: false,
    fields: [
      { name: 'invite', type: 'string', required: true },
      { name: 'key', type: 'fixed32', required: true },
      { name: 'encryptionKey', type: 'fixed32', required: true },
      { name: 'epochs', type: '@cero/epoch', required: false, array: true },
      { name: 'data', type: 'buffer', required: false }
    ]
  },

  // ─── Wire envelope types for @cero-base/core/rpc codec ─────────────────────────

  // Array of pre-encoded row buffers — used for collection responses.
  {
    name: 'rows',
    compact: false,
    fields: [{ name: 'data', type: 'buffer', required: false, array: true }]
  },

  // Parallel arrays of pre-encoded row buffers for delta batches — an empty
  // buffer marks a missing side (insert has no prev, delete no next).
  {
    name: 'changes',
    compact: false,
    fields: [
      { name: 'prev', type: 'buffer', required: false, array: true },
      { name: 'next', type: 'buffer', required: false, array: true }
    ]
  },

  // Handle creation input envelope.
  {
    name: 'create',
    compact: false,
    fields: [
      { name: 'id', type: 'string', required: false },
      { name: 'name', type: 'string', required: false }
    ]
  },

  // Self-describing blob locator — z32-encoded as a durable file id.
  {
    name: 'blob-id',
    compact: false,
    fields: [
      { name: 'coreKey', type: 'fixed32', required: true },
      { name: 'blockOffset', type: 'uint', required: true },
      { name: 'blockLength', type: 'uint', required: true },
      { name: 'byteOffset', type: 'uint', required: true },
      { name: 'byteLength', type: 'uint', required: true },
      { name: 'type', type: 'string', required: true }
    ]
  },

  // A call's connection to another device: the hello each side says first.
  {
    name: 'call-hello',
    compact: true,
    fields: [
      { name: 'version', type: 'uint', required: true },
      { name: 'timestamp', type: 'uint', required: true }
    ]
  },
  // What a call's bridge opens with: the alias at the head of each media packet it sends.
  {
    name: 'call-open',
    compact: true,
    fields: [{ name: 'alias', type: 'uint', required: true }]
  },
  // A WebRTC description from one device's UI to another's.
  {
    name: 'call-signal',
    compact: false,
    fields: [
      { name: 'type', type: 'uint', required: true }, // 0 = offer, 1 = answer
      { name: 'sdp', type: 'string', required: true }
    ]
  }
]
