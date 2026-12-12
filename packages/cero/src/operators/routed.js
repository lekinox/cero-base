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
