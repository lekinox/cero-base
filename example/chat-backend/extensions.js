import { calls, sync, t } from '@cero-base/cero/extensions'

export const extensions = [
  sync('profile', { fields: { avatar: t.file } }),
  sync('handles'),
  calls()
]
