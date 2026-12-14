import { CeroError } from '@cero-base/core/errors'
import { CLIENT } from '../lib/constants.js'
import * as worker from './worker.js'

/**
 * The verbs as an app calls them: one called on a UI's context goes to the worker, any other runs here.
 *
 * @template T
 * @param {T} operators
 * @returns {T}
 */
function route(operators) {
  const routes = {}
  for (const [name, run] of Object.entries(operators)) {
    routes[name] = (target, ...args) => {
      const client = (target?.ctx ?? target)?.[CLIENT]
      return client ? client.ask(name, target, ...args) : run(target, ...args)
    }
  }
  return routes
}

export const ROUTES = route(worker)

/**
 * Bind the names in a built spec. Each call uses the supplied context's own worker or store.
 * @param {import('../lib/spec.js').Spec} spec
 * @returns {import('../lib/spec.js').Operators}
 */
export function operatorsOf({ meta }) {
  const operators = {}
  for (const name of meta.operators ?? []) {
    operators[name] = (ctx, ...args) => run(ctx, name, ...args)
  }
  return operators
}

export async function run(ctx, name, ...args) {
  const client = ctx?.[CLIENT]
  if (client && (ctx === client.me || ctx.type)) return client.ask('operator', ctx, name, ...args)
  if (!ctx?.entry) throw CeroError.INVALID('operator context')
  const { me } = ctx.entry
  const handlers = me.device.options.operators
  if (!handlers || typeof name !== 'string' || !Object.hasOwn(handlers, name)) {
    throw CeroError.UNKNOWN('operator', name)
  }
  const out = await handlers[name](ctx, ...args)
  if (out === ctx || out === me) throw CeroError.INVALID('return data or a new handle')
  return out
}
