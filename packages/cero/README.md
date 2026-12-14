# @cero-base/cero

Cero is the JavaScript SDK for [Cero Base](https://github.com/lekinox/cero-base),
a decentralized peer-to-peer toolkit for building unstoppable apps.

Devices exchange encrypted updates directly, without a central app server.
Cero runs on Node.js and Bare and uses [Core](https://www.npmjs.com/package/@cero-base/core)
for storage, networking and identity.

> [!IMPORTANT]
> This guide uses the 4.x API. For a 3.x app, follow the
> [migration guide](https://github.com/lekinox/cero-base/blob/main/docs/api.md#upgrading-from-311)
> before upgrading. Keep your old data and spec separate from the 4.x directories.

## Save and read a note

Use Node.js 22 or newer. From a 4.x source checkout, run `npm install` at the root
and create the files below in a new subdirectory. For a published 4.x release, run
these commands in an empty project instead.

```sh
npm init -y
npm pkg set type=module
npm install @cero-base/cero@4
```

**1. Describe your data.** Notes belong to you. Messages belong to the members of a room.

```js
// schema.js
import { t } from '@cero-base/cero'

export const schema = {
  notes: t.collection({ text: t.string }),
  room: { messages: t.collection({ text: t.string }) }
}
```

**2. Build the spec.** Run `node build.js` now and after each schema change.
Keep the generated `spec/` directory between builds.

```js
// build.js
import { build } from '@cero-base/cero/build'
import { schema } from './schema.js'

await build('./spec', schema)
```

**3. Run `node app.js`.** You should see `Buy milk`. The note stays in `./data` after the app exits.

```js
// app.js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const me = await cero('./data', spec)
try {
  const { data: note } = await cero.put(me.notes, { text: 'Buy milk' })
  const { data } = await cero.get(me.notes, note.id)
  console.log(data.text)
} finally {
  await cero.close(me)
}
```

## Choose a data verb

`me.notes` is a **ref**. It selects the collection the verb works on.

| Task                               | Call                                             |
| ---------------------------------- | ------------------------------------------------ |
| Add a row                          | `cero.put(me.notes, { text })`                   |
| Replace a row                      | `cero.put(me.notes, { id, text })`               |
| Edit only the supplied fields      | `cero.set(me.notes, { id, text })`               |
| Read one row                       | `cero.get(me.notes, id)`                         |
| Read a page                        | `cero.get(me.notes, { limit: 20, offset: 0 })`   |
| Follow the same page as it changes | `cero.watch(me.notes, { limit: 20, offset: 0 })` |
| Delete a row                       | `cero.del(me.notes, id)`                         |

A single read returns `{ data }` with `null` for a miss. A page returns
`{ data, size, limit, offset, total }`. Request `total: true` for an exact count.
A watch sends an initial result and then updates.

## Share a room

Create a room with `await cero.open(me.room, { name: 'general' })`. Give a friend the
string from `await cero.invite(room)`. They join with `await cero.open(me.room, { invite })`
on their own device using the same spec. Each person can reopen it later with `{ id }`.

The [two-terminal quickstart](https://github.com/lekinox/cero-base/blob/main/docs/quickstart.md)
walks through sharing and reopening a room.

## Worker and UI

The build generates two entry points that share the app's spec. Give each side one
end of the same two-way stream. The worker owns the data directory.

```js
// Worker
import { serve } from './spec/worker.js'
const server = await serve(ipc, { storage: './data' })
```

```js
// UI
import { cero } from './spec/client.js'
const held = await cero.peek(ipc) // null on first run
const me = await cero(ipc)
```

Run `hook`, `tx`, `derive` and `receive` in the worker or in process.
For a workflow such as uploading an avatar, [register an operator](https://github.com/lekinox/cero-base/blob/main/docs/operators.md)
and import `operators` from `./spec/client.js`. One UI call runs the function in the worker.

Use `identity: { words: 24 }` for a longer phrase, `pairing: { timeout: 0 }` to wait
indefinitely and `handles: { idle: 0 }` to close unused rooms immediately.

Use `cero.STATUS` for row filters, `cero.SETUP` for setup progress and `cero.LOGS` for log levels.

## Docs

- [Quickstart](https://github.com/lekinox/cero-base/blob/main/docs/quickstart.md)
- [Guides](https://github.com/lekinox/cero-base/blob/main/docs/README.md): schema, data, sharing, your devices, network, apps, extensions, how it works
- [API reference](https://github.com/lekinox/cero-base/blob/main/docs/api.md)
- [Errors and logs](https://github.com/lekinox/cero-base/blob/main/docs/errors.md)
- [Push notifications](https://github.com/lekinox/cero-base/blob/main/docs/network.md#push-notifications) and [gateway deployment](https://github.com/lekinox/cero-base/blob/main/services/push/README.md)

## Exports

| Subpath                         | What it gives you                                                                                                                      |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `@cero-base/cero`               | `cero(dir, spec, opts)`, 29 verbs, `cero.calls` and the field types `t`                                                                |
| `@cero-base/cero/build`         | `build(specDir, schema, opts)` takes a plain object of declarations                                                                    |
| `@cero-base/cero/server`        | `serve(ipc, spec, opts)` and `Server`, the worker that owns the data                                                                   |
| `@cero-base/cero/client`        | `cero(ipc, spec, opts)`, `cero.peek(ipc, spec)`, `Client`, `t`, `cero.calls` and the verbs except `hook`, `tx`, `derive` and `receive` |
| `@cero-base/cero/extensions`    | `sync`, `calls`, `pulse`, `bundled`, `extensionsOf`, `t` and `cero` for extension modules                                              |
| `@cero-base/cero/push`          | `verify(me, payload)` while running, `receive(dir, spec, payload, opts)` while closed and `push(spec, show)`                           |
| `@cero-base/cero/push/firebase` | `firebase(messaging)` for client push notifications                                                                                    |

See [all verbs in a working app](https://github.com/lekinox/cero-base/blob/main/packages/cero/example/verbs.js).
Use `cero.calls.leave(line)` to leave locally, `cero.calls.end(line)` to end the call for everyone,
and `cero.calls.share(line.screen, null)` to stop screen sharing.

Built on the [Pear](https://pears.com) stack: Hypercore, Autobee, HyperDB, Hyperblobs, Hyperjoin, blind-peering and Bare. Runs on Node and Bare, with TypeScript declarations.

## License

Apache-2.0
