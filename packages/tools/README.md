# @cero-base/tools

Inspect a running Cero app from another process: its open rooms, their data, writes and
network stats. The tools connect over a local port and never reach the app's peers.

Use them in development only. Keep the startup token private and leave the extension out of
production.

## 1. Enable the tools in your app

Install `@cero-base/tools` in a [Cero project](https://www.npmjs.com/package/@cero-base/cero).
This example uses the [quickstart](https://github.com/lekinox/cero-base/blob/main/docs/quickstart.md) schema.

```sh
npm install @cero-base/tools
```

Add the `devtools` extension where you open the data. In an app with a UI, that is the worker.
With the default transport, the app prints the command to connect.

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

If you passed the build an inline extension array, spread it in place of `extensionsOf(spec)`.
The tools add no schema fields. `await cero.close(me)` also closes the local listener.

## 2. Inspect the running app

In a second terminal, run the command from the banner, through `npx` for a local install.
Replace `TOKEN` with the token for this run.

```sh
npx cero-tools 9111 --token TOKEN
```

The CLI lists the root and each open room, then shows writes and network stats until you press Ctrl+C.
Add a root ref such as `room` after the command to print its contents.

## 3. Read a room from code

For your own inspector, pass the same token to `connect`. This example reads it from
the `CERO_TOOLS_TOKEN` environment variable. The third argument to `session.get` picks an
open room by ID. Without it, reads go to the root.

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

`session.watch(ref, query, handleId)` streams snapshots,
`session.events()` streams each applied write and `session.stats()` streams network samples,
each with the `disk` the device's storage takes.

## Options for `devtools`

| Option           | Default             | Purpose                                            |
| ---------------- | ------------------- | -------------------------------------------------- |
| `host`, `port`   | `127.0.0.1`, `9111` | Listen on the local interface.                     |
| `token`          | Generated per run   | Checked on the first message. `false` disables it. |
| `bufferSize`     | `1000`              | Keep the most recent operations.                   |
| `sampleInterval` | `1000`              | Milliseconds between network samples.              |
| `redact`         | Default field list  | Mask values in snapshots and events.               |
| `transport`      | Loopback            | An object with `accept(handler)`.                  |

With a custom transport, you manage the token and close the transport yourself.

## Redaction

The default mask checks field names such as `seed`, `password` and `token`.
It can miss app-specific names such as `otp`. Add sensitive fields, or pass a function
that returns only what the inspector may see.

```js
devtools({ redact: { fields: ['profile.apiKey'] } })
devtools({ redact: { match: (key) => key.endsWith('Secret') } })
```

## Exports

Use `devtools` in the app and `connect` with `dial` in the inspector.
For custom integrations the package also exports `serve`, `stats`, `redact` and `loopback`.

## License

Apache-2.0
