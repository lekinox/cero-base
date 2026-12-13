import b4a from 'b4a'
import { Device } from '../lib/device.js'
import { readDevices } from '../lib/sync.js'
import { STATUS, ACTION_REVOKE } from '../lib/constants.js'
import { Tasks } from '../lib/tasks.js'
import { put } from './crud.js'

export const create = Tasks.define(
  async function create(ctx, type, name, secretKey, encryptionKey) {
    const writer = Device.keyPair(secretKey)
    const made = await ctx.shared.hold(type, { writer, encryptionKey })
    const { id, database } = made
    made.name = name
    try {
      await put(ctx.local['handle-keypairs'], { id, ...writer })
      const devices = await readDevices(ctx)
      const since = database.meta.since?.routes[`@${database.ns}/${ACTION_REVOKE}`] ?? 0
      const holds = since <= database.target && devices?.removed.length > 0
      const told = holds && (await ctx.database.hasRotated())
      const lists = told && {
        removed: b4a.concat(devices.removed),
        standing: b4a.concat(devices.standing)
      }
      await database.tx(async (batch) => {
        await batch.bootstrap()
        if (lists) await batch.call(ACTION_REVOKE, lists)
      })
      await put(ctx.handles, {
        id,
        type,
        key: database.key,
        encryptionKey,
        name,
        status: STATUS.IN
      })
      await ctx.topics.store.follow().catch(ctx.onerror)
    } finally {
      await made.close({ idle: false })
    }
    return id
  }
)
