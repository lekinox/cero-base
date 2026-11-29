import HypercoreStorage from 'hypercore-storage'
import Corestore from 'corestore'
import b4a from 'b4a'
import safetyCatch from 'safety-catch'

import c from 'compact-encoding'
import { verify, decrypt, topic } from '@cero-base/core/push'
import { CeroError } from '@cero-base/core/errors'
import { epochEntries } from '@cero-base/core/database/encryption'

import { Local } from '../local/index.js'
import { current, lock } from '../lib/swap.js'

/**
 * A push verified against the handle its topic names, read from that handle's `topics` row alone,
 * with the row it wrote when the block rode along and this device holds the handle's keys.
 *
 * @param {import('hypercore-storage')} storage
 * @param {import('../lib/spec.js').Spec} spec
 * @param {Uint8Array} payload
 * @param {import('@cero-base/core/storage').Storage} store  The root's local store, which keeps the `topics` rows.
 * @returns {Promise<{ id: string, type: string, name: string | null, newer: boolean, ref: string | null, row: object | null } | null>}
 */
export async function read(storage, spec, payload, store) {
  const id = topic(payload)
  const keys = id && (await store.get('topics', id)).data
  if (!keys) return null
  const { handle, key, type, name, writers } = keys
  const hit = await verify(storage, payload, [
    { id: handle, key, type, name, writers: keysOf(writers) }
  ])
  if (!hit) return null
  const row = await rowOf(storage, spec, hit, keys)
  return { id: hit.id, type: hit.type, name: hit.name, newer: hit.newer, ref: hit.ref, row }
}

function keysOf(bytes) {
  const out = []
  for (let i = 0; i < (bytes?.byteLength || 0); i += 32) out.push(bytes.subarray(i, i + 32))
  return out
}

// the row a push's block holds: null when none rode along, or it does not decode with what we hold
async function rowOf(storage, spec, hit, { encryptionKey, epochs }) {
  if (!hit.block || !encryptionKey) return null
  try {
    const body = await decrypt(storage, hit, {
      encryptionKey,
      epochs: epochs ? c.decode(epochEntries, epochs) : []
    })
    return body ? (spec.handles[hit.type].dispatch.decode(body).value ?? null) : null
  } catch (err) {
    safetyCatch(err)
    return null
  }
}

/**
 * A push the platform delivered while the app is dead, verified from its storage opened
 * read-only. `null` while the live app holds the storage, which shows the activity itself, and
 * for a push that is forged or about no handle here.
 *
 * @param {string} dir  The directory `cero()` opened.
 * @param {import('../lib/spec.js').Spec} spec
 * @param {Uint8Array} payload
 * @param {{ storageKey?: Uint8Array }} [opts]  The key `cero()` encrypts the local store with, if any.
 * @returns {Promise<{ id: string, type: string, name: string | null, newer: boolean, ref: string | null, row: object | null } | null>}
 */
export async function receive(dir, spec, payload, { storageKey } = {}) {
  // no directory named: nothing to verify against
  if (typeof dir !== 'string' || !dir) return null
  let held = null
  let storage = null
  let store = null
  let local = null
  try {
    held = await lock(dir)
    storage = new HypercoreStorage(await current(dir), { readOnly: true })
    await storage.ready()
    store = new Corestore(storage, { manifestVersion: 2 })
    local = new Local(null, spec, { store, storageKey })
    await local.ready()
    return await read(storage, spec, payload, local.store)
  } catch (err) {
    safetyCatch(err)
    return null
  } finally {
    await local?.close().catch(safetyCatch)
    await store?.close().catch(safetyCatch)
    await storage?.close().catch(safetyCatch)
    await held?.close().catch(safetyCatch)
  }
}

/**
 * The bare-kit push worker, a module's default export: for each push the OS hands it, one JSON
 * message, it verifies the push and, for one about new data on a handle this device holds, answers
 * with what the show handler returns, the notification `{ title, body }`, or `{}` for none. The
 * message carries `payload` (base64) as the notification brings it, and what the app's notification
 * extension adds: `storage`, the directory `cero()` opened, and `storageKey` (base64) when the app
 * encrypts its local store.
 *
 * @param {import('../lib/spec.js').Spec} spec
 * @param {(push: { id: string, type: string, name: string | null, newer: boolean, ref: string | null, row: object | null }) => { title: string, body: string } | null | undefined | Promise<{ title: string, body: string } | null | undefined>} show  The show handler: what to show for a verified push, as `cero.receive` would give it to the app.
 * @returns {(ipc: import('streamx').Duplex) => void}  The worker's `start`.
 */
export function push(spec, show) {
  if (typeof show !== 'function') throw CeroError.INVALID('push: a show handler says what to show')
  return (ipc) => {
    ipc.on('data', async (message) => {
      let shown = null
      try {
        const { storage, storageKey, payload } = JSON.parse(b4a.toString(message))
        const hit = await receive(storage, spec, b4a.from(payload, 'base64'), {
          storageKey: storageKey ? b4a.from(storageKey, 'base64') : undefined
        })
        if (hit?.newer) shown = await show(hit)
      } catch {
        // the OS waits for an answer: whatever went wrong, no notification
        shown = null
      }
      ipc.write(b4a.from(JSON.stringify(shown || {})))
    })
  }
}
