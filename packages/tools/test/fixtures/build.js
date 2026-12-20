import { t } from '@cero-base/cero'
import { build } from '@cero-base/cero/build'

const schema = {
  profile: t.single({ name: t.string, avatar: t.string }),
  messages: t.collection({ text: t.string }),
  room: { messages: t.collection({ text: t.string }) }
}

await build('./test/fixtures/spec', schema)
