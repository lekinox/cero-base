import os from 'os'
import * as worker from './spec/worker.js'

export function serve(ipc, { name = os.hostname(), ...options } = {}) {
  return worker.serve(ipc, { ...options, name })
}
