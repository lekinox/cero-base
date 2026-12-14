# chat-backend

The [terminal](../chat-terminal/README.md), [desktop](../chat-desktop/README.md) and
[mobile](../chat-mobile/README.md) apps share a schema. The terminal opens Cero directly.
The other apps use the generated worker and UI client.

From the repository root, install dependencies and build the spec.

```sh
npm install
npm run build -w chat-backend
```

The build reads `schema.js`, `extensions.js` and `operators.js` and writes `spec/`. Run the build again
after changing any input. The example regenerates the directory on every build.
For an app with existing users, [keep its spec history](../../docs/apps.md#ship-one-spec-to-both-sides).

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

Each room has its own messages, members and invitations. Cero records the original
sender in `createdBy` and the latest editor in `updatedBy`. The shared extensions
sync profiles and room names and enable calls.

## Update an avatar

The [upload operator](operators.js) writes the file record and changes the profile in
one transaction. The UI sends one request to the worker.

```js
import { operators } from 'chat-backend/client'

const { data } = await operators.upload(me, { name: file.name, type: file.type, data: bytes })
console.log(data.avatar.id)
```

See [Operators](../../docs/operators.md) for both ways to register a function.

## Boot a backend

```js
import { serve } from 'chat-backend/server'

const server = await serve(ipc, { storage: './data', name: 'alice' })
```

`serve` uses the generated `spec/worker.js` entry point. The UI imports `spec/client.js`
through `chat-backend/client`. It receives the same refs without importing the storage engine.

### First launch and recovery

`serve` forwards extra options to `cero()`. Cero persists the identity in the local store under `storage`.

On first launch, `cero.peek(ipc)` returns `null` and leaves the store empty. Call `cero(ipc)`
to create the identity. Set the profile name only when creating a new profile. Subsequent
launches reopen the same identity without a phrase.

On a fresh store, pass `{ phrase }` or `{ invite, onpairing }` to the UI client to recover or link another device. During setup,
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

The UI uses the same verbs as the worker. Keep `hook`, `tx`, `derive` and `receive` in the worker.

## Tests

```sh
npm test -w chat-backend
```
