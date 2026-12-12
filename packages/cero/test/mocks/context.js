import { Context } from '../../src/contexts/context.js'
import { Memory } from './memory.js'
import { devices, members } from './pair.js'

const context = (id) => new Context(id, { database: new Memory() })

const root = () => new Context('me', { database: new Memory(), pair: devices, device: {} })

const room = () =>
  new Context('room', { database: new Memory(), pair: members, entry: { state: 'in' } })

export { context, root, room }
