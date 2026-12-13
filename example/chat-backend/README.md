# chat-backend

Shared Cero schema, `serve` and generated UI client for the chat examples (`chat-terminal`, `chat-desktop`, `chat-mobile`).

## Schema

```js
import { t } from '@cero-base/cero'

export const schema = {
  profile: t.single({
    name: t.string,
    avatar: t.file
  }),

  room: {
    profile: t.single({ name: t.string }),
    messages: t.collection({ text: t.string }, { push: true })
  },

  local: {
    settings: t.collection({
      key: t.string,
      value: t.string
    })
  }
}
```

`room` is a child handle (its own autobee). Members + invites come from cero's builtins (`room.members`, `room.invites`). `text` is the only user field. Cero sets `createdBy` to the sender and `updatedBy` to the latest editor.

## Build the compiled spec

```sh
npm run build
```

Generates `./spec/` (hyperschema, hyperdb, hyperdispatch, hrpc). Re-run whenever the schema changes.

## Boot a backend

```js
import { serve } from 'chat-backend/server'

const server = await serve(ipc, { storage: './data', name: 'alice' })
```

`serve` uses the generated `spec/worker.js` entry point. The UI imports `spec/client.js`
through `chat-backend/client`. It receives the same refs without importing the storage engine.

### Seed lifecycle

`serve` forwards extra options to `cero()`. Cero persists the identity in the local store under `storage`.

On first launch, `cero.peek(ipc)` returns `null` and leaves the store empty. Call `cero(ipc)`
to create the identity. Set the profile name only when creating a new profile. Subsequent
launches reopen the same identity without a phrase.

Pass `{ phrase }` to recover or `{ invite }` to link another device. During setup,
`cero.peek(ipc)` returns `cero.SETUP.RECOVERING` or `cero.SETUP.LINKING` across restarts.
A configured store returns `cero.SETUP.READY`.

## Connect a client

```js
import { cero } from 'chat-backend/client'

const held = await cero.peek(ipc) // null on first run

const me = await cero(ipc)
if (held === null) await cero.set(me.profile, { name: 'Alice' })
const room = await cero.open(me.room, { name: 'general' })
await cero.put(room.messages, { text: 'hello' })
const inv = await cero.invite(room)
```

The UI uses the same verbs as the worker. Keep `hook`, `transact`, `derive` and `receive` in the worker.

## Tests

```sh
npm test
```
