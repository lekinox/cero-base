import { CeroError } from '@cero-base/core/errors'
import { CLIENT } from '../lib/constants.js'
import { owners } from './leave.js'
import { ROUTES } from './routed.js'

export * from './shared.js'
const change = ROUTES.switch
export { change as switch }

/**
 * Remove this device and erase its local data. The last device cannot be erased.
 *
 * @param {import('../lib/types.js').Root['device']} device  The current me.device.
 * @returns {Promise<void>}
 */
export async function erase(device) {
  const me = owners.get(device)
  if (!me || me.device !== device || me.closing) {
    throw CeroError.INVALID('erase takes the current device')
  }
  await ROUTES.erase(me, device.id)
  owners.delete(device)
  await me[CLIENT]?.close()
}
