import { discoveryKey } from 'hypercore-crypto'
import b4a from 'b4a'

import { CeroError } from '../lib/errors.js'

// per store a network replicates, by discovery key: the peers' requests for a core under way, and
// its purge. A core a peer asks for while it is purged opens across the delete, and throws where no
// caller can catch it or drops the connection: a request waits for the purge, and the purge for the
// requests already under way. Nothing else takes a turn here: a read waits on peers for its block
const turns = new WeakMap()

/**
 * Purge a core of a store a network replicates, never while a peer's request for it is under way.
 * One purge of a core at a time.
 *
 * @param {import('corestore')} store
 * @param {Uint8Array} key
 * @returns {Promise<Uint8Array[]>} The discovery keys purged, as `store.purge`.
 */
export async function purge(store, key) {
  const held = turns.get(store)
  if (!held) return store.purge(key)
  const id = b4a.toHex(discoveryKey(key))
  let turn = held.get(id)
  if (!turn) held.set(id, (turn = { asking: new Set(), purging: null }))
  turn.purging = Promise.allSettled([...turn.asking]).then(() => store.purge(key))
  try {
    return await turn.purging
  } finally {
    turn.purging = null
    if (turn.asking.size === 0) held.delete(id)
  }
}

// corestore answers a peer's request on the store `replicate` was called on: there, it takes its
// turn with a purge of the core it asks for
export function guard(store) {
  const attach = store._attachMaybe
  if (typeof attach !== 'function') throw CeroError.UNSUPPORTED('a corestore without _attachMaybe')
  if (turns.has(store)) return
  const held = new Map()
  turns.set(store, held)
  store._attachMaybe = async function (muxer, dk) {
    const id = b4a.toHex(dk)
    // purged meanwhile, it finds nothing to attach
    while (held.get(id)?.purging) await held.get(id).purging.then(noop, noop)
    let turn = held.get(id)
    if (!turn) held.set(id, (turn = { asking: new Set(), purging: null }))
    const asking = attach.call(this, muxer, dk)
    turn.asking.add(asking)
    try {
      return await asking
    } finally {
      turn.asking.delete(asking)
      if (turn.asking.size === 0 && !turn.purging) held.delete(id)
    }
  }
}

function noop() {}
