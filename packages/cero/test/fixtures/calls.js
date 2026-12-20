import { t } from '../../src/index.js'
import { calls } from '../../src/extensions/index.js'

export const room = { room: { messages: t.collection({ text: t.string }) } }
export const named = {
  ward: { notes: t.collection({ text: t.string }) },
  team: { notes: t.collection({ text: t.string }) }
}
export const extensions = [calls()]
export const wardOnly = [calls({ types: ['ward'] })]
