import { inTurn } from '@cero-base/core/utils'
import { STATUS } from '../lib/constants.js'
import { t } from '../lib/spec.js'
import { get, put, set, watch } from '../operators/crud.js'

const AVATAR = { avatar: t.string }

/**
 * Mirror your `profile` onto your `member` row in every handle you're in, open or closed here.
 *
 * @param {{ fields?: Record<string, object> }} [opts]  Extra fields, as `t` types.
 * @returns {import('./index.js').Extension}
 */
function profileSync({ fields = AVATAR } = {}) {
  const keys = ['name', ...Object.keys(fields)]
  const turns = new WeakMap()
  const copy = async (ctx, given) => {
    const { me } = ctx.entry
    const profile = given ?? (await get(me.profile)).data
    return profile ? mirror(me.profile, ctx.members, me.identity.id, profile, fields) : false
  }
  const write = (ctx, profile) => {
    const turn = inTurn(turns.get(ctx), () => copy(ctx, profile))
    turns.set(ctx, turn)
    return turn
  }
  const tell = (ctx, profile) =>
    write(ctx, profile).catch((err) => !ctx.closing && ctx.onerror(err))
  const stamp = async (me) => {
    const { data: profile } = await get(me.profile)
    return profile ? keys.map((key) => idOf(profile[key])) : null
  }
  return {
    name: 'profile-sync',
    schema: { profile: t.single({ name: t.string, ...fields }), members: t.extend(fields) },
    mirror: { stamp, write },
    setup(me) {
      const tellAll = (profile) => me.shared.contexts.map((ctx) => tell(ctx, profile))
      return follow(me, me.profile, (profile) => Promise.all([me.sync(), ...tellAll(profile)]))
    },
    open(ctx) {
      tell(ctx)
    }
  }
}

/**
 * Mirror a child handle's `profile` (name + avatar) onto its row in the parent's `handles`
 * list — so a handle list shows names + avatars without opening each one.
 *
 * @param {{ fields?: Record<string, object> }} [opts]  Extra fields, as `t` types.
 * @returns {import('./index.js').Extension}
 */
function handleSync({ fields = AVATAR } = {}) {
  return {
    name: 'handle-sync',
    schema: { handles: t.extend(fields) },
    open(ctx) {
      if (!ctx.profile) return
      return follow(ctx, ctx.profile, async (profile) => {
        const { me } = ctx.entry
        if (profile?.name) return mirror(ctx.profile, me.handles, ctx.id, profile, fields)
        const { data: row } = await get(me.handles, ctx.id)
        if (row?.name) await set(ctx.profile, { name: row.name })
      })
    }
  }
}

const idOf = (value) => value?.id ?? value ?? null

async function mirror(from, to, id, row, fields) {
  const { data: was } = await get(to, id)
  // A member lookup by id also returns a removal record until readmission.
  if (!was || (to.name === 'members' && was.status !== STATUS.IN)) return false
  const out = { id }
  for (const key of ['name', ...Object.keys(fields)]) {
    out[key] = await carried(from, to, key, row[key], idOf(was[key]))
  }
  const changed = Object.keys(out).some((key) => out[key] !== idOf(was[key]))
  if (changed) await set(to, out, { upsert: false })
  return changed
}

async function carried(from, to, key, value, had) {
  const file = from.store.refs[from.name]?.files?.includes(key) && idOf(value)
  if (!file) return value ?? null
  const copied = had && (await get(to.ctx.files, had)).data?.from === file
  if (copied || !to.ctx.database.writable) return had
  const { store } = from.ctx.files
  const { type } = store.file(file)
  const copy = { data: await store.bytes(file), type, name: value.name ?? null, from: file }
  return (await put(to.ctx.files, copy)).data.id
}

function follow(ctx, ref, fn) {
  const stream = watch(ref)
  stream.on('data', ({ data }) => fn(data).catch((err) => !ctx.closing && ctx.onerror(err)))
  return () => stream.destroy()
}

export { profileSync, handleSync, follow }
