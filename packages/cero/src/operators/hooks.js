import { CeroError } from '@cero-base/core/errors'
import { onAbort } from '@cero-base/core/utils'

/**
 * @typedef {import('../lib/types.js').HookContext} HookContext
 * @typedef {import('../lib/types.js').Ref} Ref
 */

/**
 * Rule that runs before a write to `ref` lands, or before an action does: at apply, on every
 * peer, inside the op's transaction. Return `false` to refuse it: the writer's own call rejects
 * with `REFUSED`. `ctx` is
 * `{ op, name, row, existing, id, memberId, role, device, ts, get, put, set, del }`; mutate
 * `ctx.row` to rewrite what is stored. `op` is the op as it applies, so an upsert on a
 * collection is a `put`. The four operators on `ctx` read and write the handle as it stands at this
 * op, inside the transaction. Must be deterministic: read only `ctx`, never a clock or local
 * state. On a type ref (`me.room.notes`) it reaches every handle of the type before the handle
 * opens; register in an extension's `setup` to see every op the root applies too. The imported
 * operators throw inside a hook; use the ones on `ctx`. Not available over RPC.
 *
 * On `members`, removing someone or changing her rank is the rank's call by default: the writer
 * outranks whom she acts on, and `ctx.ranked` says whether she does. A rule there may return
 * `'grant'` to allow what rank alone refuses (a bare `true` grants nothing), or `false` to refuse
 * what it allows, and only a writer's grant counts. It is decided before anything moves. The
 * last owner is never removed nor demoted.
 *
 * @param {Ref} ref
 * @param {(ctx: HookContext) => unknown} fn
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {() => void}
 */
function before(ref, fn, opts) {
  return hook('before', ref, fn, opts)
}

/**
 * Rule that runs after a write to `ref` lands, at apply, on every peer, inside the op's
 * transaction. On an action it is what the action does. Write derived rows through `ctx.put` /
 * `ctx.set` / `ctx.del`; a throw refuses the whole op. Same `ctx`, determinism and reach as
 * `before`. Use `watch(ref)` instead to observe writes locally.
 *
 * @param {Ref} ref
 * @param {(ctx: HookContext) => unknown} fn
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {() => void}
 */
function after(ref, fn, opts) {
  return hook('after', ref, fn, opts)
}

// a rule runs on the database, also for files, which reads through the device
function hook(phase, ref, fn, { signal } = {}) {
  const { ctx, name, type } = ref
  const refs = type ? ctx.device.spec.handles[type].meta.refs : ctx.database.refs
  if (refs[name].live) throw CeroError.INVALID('no rule runs on ' + name)
  if (type) {
    const off = ctx.shared.each(type, (shared) => hook(phase, shared[name], fn))
    onAbort(signal, off)
    return off
  }
  const { database } = ctx
  const { kind } = refs[name]
  const writes = { action: [name], single: ['set', 'del'] }[kind] ?? ['put', 'set', 'del']
  const run = (op) =>
    fn(
      op,
      contextOf(op, () => ctx.over({ ...op, refs }))
    )
  const mine = (op) => (kind === 'action' || op.name === name ? run(op) : undefined)
  const offs = writes.map((each) => database[phase](each, mine))
  const stop = () => offs.forEach((off) => off())
  const unheard = onAbort(signal, stop)
  return () => {
    stop()
    unheard?.()
  }
}

const contexts = new WeakMap()

function contextOf(op, make) {
  if (contexts.has(op)) return contexts.get(op)
  let made = null
  const context = new Proxy({}, { get: (target, key) => (made ??= make())[key] })
  contexts.set(op, context)
  return context
}

export { before, after }
