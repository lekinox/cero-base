# chat-backend

The shared backend for the [terminal](../chat-terminal/README.md),
[desktop](../chat-desktop/README.md) and [mobile](../chat-mobile/README.md) chat apps. The terminal
app opens Cero directly. The desktop and mobile apps run Cero in a background
[worker](../../docs/apps.md) and reach it through the generated UI client.

From the repository root, install dependencies and build the spec.

```sh
npm install
npm run build -w chat-backend
```

The build reads `schema.js`, `extensions.js` and `operators.js` and writes the spec, the code your
app imports, to `spec/`. Rebuild after changing any of them. This example regenerates `spec/` each
time, but an app with users [keeps its spec
history](../../docs/apps.md#ship-one-spec-to-both-sides).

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

A `t.single` holds one record and a `t.collection` holds many rows. Each room has its own messages,
members and invitations. Cero records a message's author in `createdBy` and its last editor in
`updatedBy`. `local` data stays on this device. The [extensions](extensions.js) copy your profile
into each room and room names into your room list, and turn on calls.

## Update an avatar

An [operator](../../docs/operators.md) is your own function that runs in the worker, so the UI calls
it in one request. The [upload operator](operators.js) saves the file and points the profile at it
in one transaction.

```js
import { operators } from 'chat-backend/client'

const { data } = await operators.upload(me, { name: file.name, type: file.type, data: bytes })
console.log(data.avatar.id)
```

## Start the worker

```js
import { serve } from 'chat-backend/server'

const server = await serve(ipc, { storage: './data', name: 'alice' })
```

`ipc` is the stream to the UI. `serve` runs the generated `spec/worker.js` and passes its other
options to `cero()`. `name`, the device name, defaults to the hostname. The UI imports
`spec/client.js` through `chat-backend/client`. It gets the same refs, such as `me.profile`, without
loading the storage engine.

### First launch and recovery

Cero saves the identity in `storage`. On first launch, `cero.peek(ipc)` returns `null` and creates
nothing. Then `cero(ipc)` creates the identity. Set the profile name only on that first launch.
Later launches reopen the same identity without a phrase.

To recover an identity or link another device, start from an empty store and pass `{ phrase }` or `{
invite, onpairing }` to the UI client. Until setup finishes, `cero.peek(ipc)` returns
`cero.SETUP.RECOVERING` or `cero.SETUP.LINKING`, even after a restart. Then it returns
`cero.SETUP.READY`.

## Connect the UI

```js
import { cero } from 'chat-backend/client'

const held = await cero.peek(ipc) // null on first run

const me = await cero(ipc)
if (held === null) await cero.set(me.profile, { name: 'Alice' })
const room = await cero.open(me.room, { name: 'general' })
await cero.put(room.messages, { text: 'hello' })
const inv = await cero.invite(room)
```

The UI uses the same verbs as the worker, except `hook`, `tx`, `derive` and `receive`, which run
only in the worker.

## Tests

```sh
npm test -w chat-backend
```
