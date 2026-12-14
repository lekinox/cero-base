import { RPCClient } from '@cero-base/core/rpc'
import { CeroError } from '@cero-base/core/errors'
import { credentials } from '../operators/switch.js'
import { level } from '../lib/log.js'

// One reader owns the framing of a pipe, including between a peek and a failed sign-in.
const pipes = new WeakMap()

export function pipe(ipc, spec) {
  const held = pipes.get(ipc)
  if (held) {
    if (held.spec.rpc !== spec.rpc) throw CeroError.INVALID('client spec mismatch')
    return held
  }
  const peer = new RPCClient({ ipc, spec })
  pipes.set(ipc, peer)
  peer.framed.once('close', () => pipes.delete(ipc))
  return peer
}

/**
 * Inspect the worker's store before choosing how to open it.
 * @param {import('streamx').Duplex} ipc
 * @param {import('../lib/spec.js').Spec} spec
 * @returns {Promise<'ready' | 'recovering' | 'linking' | null>}
 */
export async function peek(ipc, spec) {
  const peer = pipe(ipc, spec)
  await peer.ready()
  const { state, error } = await peer.rpc.peek({ signature: spec.meta.signature }).catch(fail)
  if (error) throw errorOf(error)
  return state ?? null
}

export async function identify(rpc, signature, options, from) {
  credentials(options, from != null)
  const { phrase, invite, onpairing } = options
  if (phrase) return rpc.restore({ signature, phrase, from })
  if (!invite) return rpc.init({ signature })
  let identity
  for await (const reply of rpc.link({ signature, invite, from })) {
    if (reply.request) onpairing?.(reply.request)
    else identity = reply
  }
  if (!identity) throw CeroError.CLOSED('link')
  return identity
}

// The UI receives actionable errors. Only the separate log view removes private details.
export function details(err) {
  const { message = String(err), code, reason, rule, fatal, stack } = err ?? {}
  return { message, code, reason, rule, fatal, stack, level: level(err) }
}

export function errorOf({ message, ...fields }) {
  if (!fields.stack) delete fields.stack
  return Object.assign(new Error(message), fields)
}

export function failure(err) {
  return Object.assign(err, { level: level(err) })
}

export function fail(err) {
  throw failure(err)
}

export function hear(stream, onerror) {
  stream.on('data', (error) => onerror(errorOf(error)))
  stream.on('error', (err) => {
    if (err.code !== 'CHANNEL_CLOSED') onerror(failure(err))
  })
}
