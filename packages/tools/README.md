# @cero-base/tools

Inspect a running Cero app from another process. The tools use a local connection and
read the app's existing data and network counters. They never join its swarm.

Use this in development only. Keep the startup token private and disable the extension
in production builds.

## 1. Enable the tools in your app

Install `@cero-base/tools` in a [Cero project](https://www.npmjs.com/package/@cero-base/cero).
This example uses the [quickstart](https://github.com/lekinox/cero-base/blob/main/docs/quickstart.md) schema.

```sh
npm install @cero-base/tools
```

Add the extension where you open the data. For an app with a UI, that is the worker.
Keep the default transport so the startup banner includes the generated token.

```js
import { cero } from '@cero-base/cero'
import { extensionsOf } from '@cero-base/cero/extensions'
import { devtools } from '@cero-base/tools'
import { spec } from './spec/index.js'

const me = await cero('./data', spec, {
  extensions: [...extensionsOf(spec), devtools({ port: 9111 })]
})
const room = await cero.open(me.room, { name: 'general' })
await cero.put(room.messages, { text: 'Hello' })
```

If you built the schema with an inline extension array, spread that array in place of
`extensionsOf(spec)`. The tools add no schema fields. Calling `await cero.close(me)`
also closes the default local listener.

## 2. Inspect the running app

In a second terminal, use the command from the banner. For a local npm install, run it
through `npx`. Replace `TOKEN` with the token for this run.

```sh
npx cero-tools 9111 --token TOKEN
```

The CLI lists open handles and displays events and network stats until you press Ctrl+C.
Append a root ref such as `room` to print its current contents.

## 3. Read a room from code

For a custom inspector, pass the same token to `connect`. This example reads it from the
`CERO_TOOLS_TOKEN` environment variable. The third argument to `get` selects an open
room. Without a handle ID, reads target the root.

```js
import { connect, dial } from '@cero-base/tools'

const token = process.env.CERO_TOOLS_TOKEN
const session = await connect(dial({ port: 9111 }), { token })
try {
  const handles = await session.handles()
  const room = handles.find(({ type }) => type === 'room')
  if (room) {
    const { data } = await session.get('messages', { limit: 20 }, room.id)
    console.log(data.map((message) => message.text))
  }
} finally {
  session.close()
}
```

While the session is open, `session.watch(ref, query, handleId)` streams snapshots,
`session.events()` streams applied operations and `session.stats()` streams samples.

## Options for `devtools`

| Option           | Default             | Purpose                                                                                                            |
| ---------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `host`, `port`   | `127.0.0.1`, `9111` | Listen on the local interface.                                                                                     |
| `token`          | Generated per run   | Authenticate the first frame. `false` disables the check.                                                          |
| `bufferSize`     | `1000`              | Keep the most recent operations.                                                                                   |
| `sampleInterval` | `1000`              | Milliseconds between network samples.                                                                              |
| `redact`         | Default field list  | Mask values in snapshots and events.                                                                               |
| `transport`      | Loopback            | Supply an object with `accept(handler)`. For a custom transport, manage the token and transport lifetime yourself. |

## Redaction

The default mask checks field names such as `seed`, `password` and `token`.
It can miss app-specific names such as `otp`. Add sensitive fields or supply a function
that returns only fields the inspector should see.

```js
devtools({ redact: { fields: ['profile.apiKey'] } })
devtools({ redact: { match: (key) => key.endsWith('Secret') } })
```

## Exports

Use `devtools` in the app and `connect` with `dial` in the inspector.
For custom integrations the package also exports `serve`, `stats`, `redact` and `loopback`.

## License

Apache-2.0
