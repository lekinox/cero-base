import { t } from '../../src/index.js'
import { sync } from '../../src/extensions/index.js'

// an app that mirrors a field of its own beside the name, in place of the avatar
const fields = { bio: t.string, picture: t.file }

export const extensions = [sync('profile', { fields }), sync('handles', { fields })]
