# chat-backend

Shared cero schema + `serve` / `connect` helpers used by every chat example (`chat-terminal`, `chat-desktop`, `chat-mobile`).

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

const me = await serve(ipc, { storage: './data', name: 'alice' })
```

`serve` boots cero with the chat schema as soon as it is called and serves it over the given duplex stream (`ipc`). It returns the server; the root lives in the worker.

### Seed lifecycle

`serve` forwards any extra options straight to `cero()`; cero — not `serve` — owns the identity, persisting it in the on-disk `local` store under `${storage}`:

- First launch: the worker opens nothing until the UI connects. `connect(ipc, { name })` creates a fresh identity and stores its seed in the local `master` row.
- Subsequent launches: re-opening the same `${storage}` dir loads that stored identity back — no phrase needed.
- Recovery: the UI's `connect(ipc, { phrase })` recovers from a phrase, `connect(ipc, { invite })` links; in process, `cero(dir, spec, { phrase })`. A recovery or a link waits for a device of the profile, across restarts: `isInitialized(storage)` reads `'recovering'` or `'linking'` until it ends.

## Connect a client

```js
import { cero } from '@cero-base/cero/client'
import { connect } from 'chat-backend/client'

const me = await connect(ipc) // the UI's root, the same shape as the worker's
const room = await cero.open(me.room, { name: 'general' })
await cero.put(room.messages, { text: 'hello' })
const inv = await cero.invite(room)
```

The UI uses the same verbs as the worker. Keep `hook`, `transact`, `peek`, `derive` and `receive` in the worker.

## Tests

```sh
npm test
```
