import { t } from '../lib/spec.js'
import { get, set, watch } from '../lib/operators.js'
import { mirror } from './mirror.js'

/**
 * Mirror a child handle's `profile` (name + avatar) onto its row in the parent's `handles`
 * list — so a handle list shows names + avatars without opening each one.
 *
 * @param {{ fields?: Record<string, object> }} [opts]  Extra fields, as `t` types.
 * @returns {import('./index.js').Extension}
 */
export function handleSync({ fields = { avatar: t.string } } = {}) {
  return {
    name: 'handle-sync',
    schema: { handles: t.extend(fields) },
    setup(me) {
      // one mirror of a handle at a time: the next finds the row as the last left it
      const mirrors = new WeakMap()
      const sync = (child, data) => {
        child.name = data.name
        const run = () => mirror(child.profile, data, fields, me.handles, child.id)
        const next = (mirrors.get(child) || Promise.resolve()).then(run, run)
        mirrors.set(child, next)
        return next
      }
      const onHandle = (child, opts) => {
        if (!child.profile) return
        if (opts.name) set(child.profile, { name: opts.name }).catch(me._onerror)
        watch(child.profile).on('data', ({ data }) => {
          if (data?.name) sync(child, data).catch(me._onerror)
        })
      }
      // a handle closed here, opened for what another device wrote there, as it applied it
      const read = async (child) => {
        if (!child.profile) return
        const { data } = await get(child.profile)
        if (data?.name) await sync(child, data)
      }
      me.on('handle', onHandle)
      me._readers.push(read)
      return () => {
        me.off('handle', onHandle)
        me._readers.splice(me._readers.indexOf(read), 1)
      }
    }
  }
}
