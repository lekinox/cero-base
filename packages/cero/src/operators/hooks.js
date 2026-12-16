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
  const { ctx, type, name } = ref
  const meta = type ? ctx.shared.spec.handles[type].meta : ctx.database
  const info = meta?.refs[name]
  if (!info || info.live || info.kind === 'handle') {
    throw CeroError.INVALID('shared rows or actions only')
  }
  const hooks = phases.map((phase) => [phase, rules[phase]])
  const attach = (target) => register(target, name, info.kind, hooks)
  // Checking a directed invite replays the same writes as opening the handle.
  const stop = type ? ctx.shared.each(type, attach, { readers: true }) : attach(ctx)
  const detach = onAbort(signal, stop)
  return () => {
    detach?.()
    stop()
  }
}

function register(ctx, name, kind, hooks) {
  // Files resolve through a wrapper, but every write hook belongs to the database.
  const { database } = ctx
  const writes = { action: [name], single: ['set', 'del'] }[kind] ?? ['put', 'set', 'del']
  const offs = []
  for (const [phase, fn] of hooks) {
    const run = (op) => {
      if (kind !== 'action' && op.name !== name) return
      return fn(op, contextOf(op, ctx))
    }
    for (const write of writes) offs.push(database[phase](write, run))
  }
  return () => offs.forEach((off) => off())
}

const contexts = new WeakMap()

function contextOf(op, ctx) {
  if (contexts.has(op)) return contexts.get(op)
  let made = null
  const make = () => ctx.over({ ...op, refs: ctx.database.refs })
  const context = new Proxy({}, { get: (target, key) => (made ??= make())[key] })
  contexts.set(op, context)
  return context
}
