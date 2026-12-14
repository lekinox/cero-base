import { t } from '../../src/index.js'

// an app may name a table tasks, wherever it keeps one
const tasks = t.collection({ text: t.string, status: t.uint })

export const fixture = {
  files: t.extend({ metadata: t.json }),
  tasks,
  local: { tasks },
  messages: t.collection({ text: t.string }),
  settings: t.single({ theme: t.string, picture: t.file }),
  ping: t.action({ text: t.string }),
  team: {
    profile: t.single({ name: t.string, avatar: t.string, bio: t.string, picture: t.file }),
    messages: t.collection({ text: t.string }, { push: true }),
    notes: t.collection({ text: t.string, cover: t.file, metadata: t.json }),
    tasks
  },
  group: { notes: t.collection({ text: t.string }) }
}
