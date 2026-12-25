import { bundled, cero } from '@cero-base/cero/extensions'

const owned = { before: ({ role }) => role === 'owner' }
const single = { before: ({ id, memberId }) => id === memberId }
const personal = { before: ({ id, memberId }) => id.split('/').pop() === memberId }

const rules = {
  name: 'rules',
  setup(me) {
    cero.hook(me.app.config, owned)
    cero.hook(me.app.releases, owned)
    cero.hook(me.app.keys, single)
    cero.hook(me.app.signatures, personal)
  }
}

export const extensions = [...bundled, rules]
