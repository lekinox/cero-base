import { discoveryKey } from 'hypercore-crypto'
import b4a from 'b4a'

import { CeroError } from '../lib/errors.js'

const turns = new WeakMap()

function pending(held, id) {
  let turn = held.get(id)
  if (!turn) {
    turn = { asking: new Set(), purging: null }
    held.set(id, turn)
  }
  return turn
}

/**
 * Purge a core of a store a network replicates, never while a peer's request for it is under way.
 * One purge of a core at a time.
 *
 * @param {import('corestore')} store
 * @param {Uint8Array} key
 * @returns {Promise<Uint8Array[]>} The discovery keys purged, as `store.purge`.
 */
export async function purge(store, key) {
  const core = { discoveryKey: discoveryKey(key) }
  const held = turns.get(store)
  if (!held) return store.purge(core)
  const id = b4a.toHex(core.discoveryKey)
  const turn = pending(held, id)
  if (turn.purging) return turn.purging
  turn.purging = Promise.allSettled(turn.asking).then(() => store.purge(core))
  try {
    return await turn.purging
  } finally {
    turn.purging = null
    if (turn.asking.size === 0) held.delete(id)
  }
}

export function guard(store) {
  const attach = store._attachMaybe
  if (typeof attach !== 'function') throw CeroError.UNSUPPORTED('a corestore without _attachMaybe')
  if (turns.has(store)) return
  const held = new Map()
  turns.set(store, held)
  store._attachMaybe = async function (muxer, coreDiscoveryKey) {
    const id = b4a.toHex(coreDiscoveryKey)
    while (held.get(id)?.purging) await held.get(id).purging.then(noop, noop)
    const turn = pending(held, id)
    const asking = attach.call(this, muxer, coreDiscoveryKey)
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
