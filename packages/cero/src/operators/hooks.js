import { CeroError } from '@cero-base/core/errors'
import { onAbort } from '@cero-base/core/utils'

/**
 * @typedef {import('../lib/types.js').HookContext} HookContext
 * @typedef {import('../lib/types.js').Ref} Ref
 * @typedef {(op: HookContext, ctx: import('../lib/types.js').Context) => unknown} Rule
 */

/**
 * Apply deterministic rules on every peer inside each write. A before rule may edit
 * `op.row` or return false to refuse the write. An after rule may write related rows
 * through `op.put`, `op.set` or `op.del`. A throw rolls back the whole operation.
 * On an action the after rule implements it. Register rules in an extension's setup
 * so they also run during replay. Use a type ref to cover every room of that type.
 * On members, a before rule may return 'grant' to override rank for a writer.
 * It cannot remove or demote the last owner. Use watch for local effects.
 *
 * @param {Ref} ref
 * @param {{ before: Rule, after?: Rule } | { before?: Rule, after: Rule }} rules
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {() => void} Remove both rules.
 */
export function hook(ref, rules, { signal } = {}) {
  const phases = ['before', 'after'].filter((phase) => rules?.[phase] !== undefined)
  if (!phases.length || phases.some((phase) => typeof rules[phase] !== 'function')) {
    throw CeroError.INVALID('expected before or after')
  }
  const offs = phases.map((phase) => register(phase, ref, rules[phase]))
  const stop = () => offs.forEach((off) => off())
  const detach = onAbort(signal, stop)
  return () => {
    detach?.()
    stop()
  }
}

function register(phase, ref, fn) {
  const { ctx, name, store, type } = ref
  if (type) return ctx.shared.each(type, (shared) => register(phase, shared[name], fn))
  const { kind } = store.refs[name]
  const writes = { action: [name], single: ['set', 'del'] }[kind] ?? ['put', 'set', 'del']
  const run = (op) =>
    fn(
      op,
      contextOf(op, () => ctx.over({ ...op, refs: store.refs }))
    )
  const mine = (op) => (kind === 'action' || op.name === name ? run(op) : undefined)
  const offs = writes.map((each) => store[phase](each, mine))
  return () => offs.forEach((off) => off())
}

const contexts = new WeakMap()

function contextOf(op, make) {
  if (contexts.has(op)) return contexts.get(op)
  let made = null
  const context = new Proxy({}, { get: (target, key) => (made ??= make())[key] })
  contexts.set(op, context)
  return context
}
