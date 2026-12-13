import path from 'path'
import HypercoreStorage from 'hypercore-storage'
import Corestore from 'corestore'
import b4a from 'b4a'
import { Storage, CeroError } from '@cero-base/core'
import { ROUTES } from '../operators/routed.js'
import { read, shown } from './topics.js'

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
async function receive(dir, spec, payload, { storageKey } = {}) {
  const open = []
  try {
    const storage = new HypercoreStorage(path.join(dir, 'main'), { readOnly: true })
    const store = new Corestore(storage, { manifestVersion: 2 })
    const local = new Storage({ backend: 'bee', spec: spec.local, store, storageKey })
    open.push(storage, store, local)
    await local.ready()
    return await read(storage, spec, payload, local)
  } catch {
    return null
  } finally {
    for (const part of open.reverse()) await part.close().catch(() => {})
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
 * @param {(push: { id: string, type: string, name: string | null, newer: boolean, ref: string | null, row: object | null }) => { title: string, body: string } | null | undefined | Promise<{ title: string, body: string } | null | undefined>} show  The show handler: what to show for a verified push, as `verify` would give it to the app.
 * @returns {(ipc: import('streamx').Duplex) => void}  The worker's `start`.
 */
function push(spec, show) {
  if (typeof show !== 'function') throw CeroError.INVALID('show must be a function')
  const answer = async (message) => {
    const { storage, storageKey, payload } = JSON.parse(b4a.toString(message))
    const key = storageKey ? b4a.from(storageKey, 'base64') : undefined
    const hit = await receive(storage, spec, b4a.from(payload, 'base64'), { storageKey: key })
    return (hit?.newer && (await show(hit))) || {}
  }
  const reply = (ipc, shown) => ipc.write(b4a.from(JSON.stringify(shown)))
  return (ipc) =>
    ipc.on('data', (message) =>
      answer(message).then(
        (shown) => reply(ipc, shown),
        () => reply(ipc, {})
      )
    )
}

export { read, receive, push }
export const { verify } = ROUTES
