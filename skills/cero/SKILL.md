---
name: cero
description: >-
  How to build decentralized peer-to-peer apps with Cero (@cero-base/cero), the
  SDK of Cero Base. Use for any task on a project that depends on @cero-base/*:
  designing a schema, reading and writing data, handles and invites, roles,
  confirming joins, multi-device identity and phrase recovery, apps with a UI
  over a Bare worker or worklet, extensions and hooks, mirrors and Bluetooth,
  or "build a p2p app with cero".
---

# Cero

Cero Base is a decentralized peer-to-peer toolkit for building unstoppable apps.
The Cero SDK runs on Node.js and Bare. Devices exchange encrypted updates directly.
Use `@cero-base/cero` for apps, `@cero-base/core`
for lower-level primitives and `@cero-base/tools` for local development.

These guides target Cero 4.x. When upgrading from 3.x, back up the original store and spec,
export data with the old app, and use fresh directories for 4.x. Upgrade the worker, UI and
peers together. See [migration](references/api.md#upgrading-from-311).

Start with [a working app](references/quickstart.md). The [guide index](#where-to-read)
lists the other tasks.

## Mental model

- `me = await cero(dir, spec)` is the root: the user, their devices, their handles.
- A handle is a space shared with other people: `cero.open(me.room, { name })` creates one,
  `cero.open(me.room, { invite })` joins one, `cero.open(me.room, { id })` reopens one.
  Supply exactly one selector. Use `{ name: null }` for an unnamed room.
  `cero.get(me.room)` lists joined rooms. Use `{ status: cero.STATUS.ASKING }` for waiting joins
  or `{ status: [cero.STATUS.ASKING, cero.STATUS.JOINING] }` for both stages. An id reads any stage.
- `me` and every handle are contexts: plain state, no methods. Refs hang off them: `me.notes`,
  `room.messages`, and the builtins `members`, `devices`, `invites`, `requests`, `handles`,
  `files`, `status` on every context, `topics`, `nearby` and `logs` on `me`.
- Call verbs on `cero`. Read data with `cero.get(ref)` and follow updates with `cero.watch(ref)`.
  `cero.set(ref, row)` edits the supplied fields. `cero.put(ref, row)` replaces the entire row,
  dropping omitted optional fields. `cero.del(ref, id)` deletes one row.
- `get` on one row, `set` and `put` return `{ data }` with `null` for a miss. `del` resolves to `undefined`. A list returns
  `{ data, size, limit, offset, total }`. A skipped count is `null`. Use `total: true` to force one.
  Shared collection rows preserve `id`, `index`, `createdAt` and `createdBy` across edits.
  `updatedAt` and `updatedBy` track the latest write. Older rows can have a null creator.
  Pass a resolved `t.file` back to `set` to keep it, or `null` to clear it.
  Declare `metadata: t.json` for optional app details and `status: t.uint` for an app lifecycle.
- Use `cero.hook(ref, { before, after })` for deterministic rules on every peer. Either rule can
  stand alone. Group writes with `cero.tx(room, async (batch) => { ... })` using the batch's refs.
- A user can have several devices. A device linked by invite has no recovery phrase to reveal.
  Each device writes its own log.

## The workflow, always the same three files

```js
// schema.js
import { t } from '@cero-base/cero'

export const schema = {
  notes: t.collection({ title: t.string, body: t.string }),
  room: { messages: t.collection({ text: t.string }) }, // an object is a room type
  local: { settings: t.collection({ key: t.string, value: t.string }) } // this device only
}
```

```js
// build.js: run it after every schema change, over the same spec/
import { build } from '@cero-base/cero/build'
import { schema } from './schema.js'

await build('./spec', schema)
```

```js
// app.js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const me = await cero('./data', spec)
await cero.put(me.notes, { title: 'first', body: 'hello' })

const room = await cero.open(me.room, { name: 'general' })
const invite = await cero.invite(room) // give this string to a friend
await cero.put(room.messages, { text: 'hi' })
for await (const { data } of cero.watch(room.messages)) console.log(data)
```

A friend with the same `spec/` joins with `cero.open(me.room, { invite })`. Another device of yours:
`cero('./data', spec, { phrase })` in a fresh directory.

## Rules

1. **Open against the built spec**, never the raw schema. The app, the worker and the UI import the
   same generated spec. Import `spec/index.js` in process, `spec/worker.js` in the worker and `spec/client.js` in the UI. Keep `spec/` in git.
2. **Keep simple helpers local.** For one worker request across several steps, register
   `{ operators: '../operators.js' }` at build time or pass `{ operators }` at build and startup.
   Import `operators` from the generated client and call `operators.upload(me, file)`. Use
   `cero.tx` inside the operator for grouped writes. Hooks and actions enforce rules on every
   device. See [operators](references/operators.md).
3. **Register extensions once.** Use `build('./spec', schema, { extensions: '../extensions.js' })`
   for automatic worker registration. With `build('./spec', schema, { extensions })`, repeat a
   nonempty inline list in `cero(dir, spec, { extensions })` or `serve(ipc, { storage, extensions })`.
   Omit the option for the bundled defaults or use `[]` to disable them. Give named extensions
   unique names. Both `setup(me)` and `open(handle)` may be async and return cleanup functions.
   A hook on a type ref (`me.room.notes`) reaches every handle of the type.
4. **Add fields at the end.** Removing a field or changing its type fails the build; reordering two
   fields of the same type swaps their data. To ship something before handles use it, mark it
   `t.later(...)`: handles stay at the previous version, so older devices keep writing, until a
   release drops the mark and an owner's or an admin's device moves them. Ask `await cero.supports(room.notes,
'due')` before showing it; writing it before then throws `UNSUPPORTED`.
5. **`put` writes a whole row, `set` merges.** `put` creates a row, or replaces it whole when you
   pass an existing `id`. `set` merges your fields over the stored row on this device and writes it:
   of two devices setting one row at once, the one applied last wins. On a single, always `set`.
   Add `files: t.extend({ metadata: t.json })` at the root for file metadata. Upload with `put`
   and edit with `set(room.files, { id, metadata })`. Read the full row for metadata. A `t.file`
   reference contains only `id`, `type`, `size` and `url`.
6. **Use the facade.** `import { cero } from '@cero-base/cero'` (or `./spec/client.js` in a UI) and call
   `cero.put`, `cero.get`, `cero.open`. Never alias named imports. Contexts have no methods.
7. **Cleanup follows the context.** `watch` streams end with their context, or pass
   `cero.watch(ref, query, { signal })`; `await cero.close(me)` on shutdown.
8. **Invites come from handles.** `cero.invite(room, { role })` admits a member at that rank
   (`owner`, `admin`, `member`, `reader`; `member` by default). A `confirm` invite holds each join in
   `room.requests` until `cero.accept(room, request)` or `cero.decline(room, request, { reason })`.
   `cero.del(room.members, id)` removes a member and rotates the handle's key in the same step;
   `await cero.rotate(room)` rotates it at any other time. `cero.revoke(room, invite)` takes the code
   or the `id` of its `room.invites` row. `cero.invite(room, { to, from, ttl })` lets in `to`, a member
   of `from`, a handle you both are in, by member id: the room appears in their list with nothing
   called on their side. A new invite returns a code. A retry with the same role returns `null`
   after delivery, during admission or once joined. Use the pending invite id for revocation.
   A join waiting for approval is ended from any device with `cero.cancel(me, invite)`; the latest
   ask stands, so asking again under another invite takes the older request back. A leave deletes
   the room's row; a row that ended otherwise (`denied`, `expired`, `removed`, `cancelled`) stays
   until cleanup at launch after two days. Cancelled joins can clear sooner. Use
   `cero.del(me.room, id)` to delete an ended row yourself.
9. **A phrase recovers, it never creates.** `cero(dir, spec)` in an empty directory makes a new identity.
   Use `identity: { words: 24 }` for a longer phrase or `handles: { idle: 0 }` to close idle handles immediately.
   Show `await cero.reveal(me)` to the user once. With a phrase, Cero finds one of the user's devices
   (same `channel` and `mirrors`) and recovers, or rejects with `TIMEOUT` past `pairing.timeout`
   (30 s by default, `0` waits as long as it takes). `await cero.peek(dir, spec)` reads `null` on a
   first run, `'ready'`, or `'recovering'` / `'linking'` while a recovery or a link waits for another
   device. `cero.set(me.devices, { id, name })` names a device; `cero.del(me.devices, id)` removes a
   lost one: it loses its seat everywhere and every room rotates its key.
10. **Bare has no Node globals.** Import `fs`, `path`, `crypto` plainly, no `node:` prefix, and map
    them in your package.json `imports` (`"fs": { "bare": "bare-fs", "default": "fs" }`), as Cero
    does for its own.
11. **An action is its `after` hook.** `cero.hook(me.room.promote, { after: fn })` in an extension's `setup`
    is what `cero.call(room.promote, args)` does, on every peer. An action with no `after` hook
    throws `INVALID`. In a hook, `row` is `null` on a delete.

## Identity, mail and calls

- Use `cero.switch(me, { phrase })` or `cero.switch(me, { invite, onpairing })` to replace an
  existing identity on this device. A successful change deletes the previous local store.
  `cero.erase(me.device)` erases this device unless it is the last one.
- Use `cero.derive(secret)` for the shareable address, `cero.send(me, address, value)`
  to queue mail and `cero.receive(me, secret, fn)` to handle it. Import `verify` from
  `@cero-base/cero/push` for a live push.
- Add `calls()` to the extensions for `cero.calls.dial(room)`, `mute(line.audio)`,
  `share(line.screen, stream)`, `decline(room, ring)`, `leave(line)` and `end(line)`.
  `cero.calls.share(line.screen, null)` stops sharing. Leaving is local. Ending closes every line.
  `cero.get(line.call)` reads the call row. Use `{ status: cero.STATUS.CONNECTED }` on `line.peers`,
  `{ endedAt: 0 }` on `room.calls`, or `{ status: cero.STATUS.ANSWERED }` for ongoing answered calls.
  Peer rows use `memberId`. Participant rows have `callId`, `memberId` and `seenAt`. Incoming rings have `rungBy`, `rungAt` and `expiresAt`.

## Reading

```js
const { data, total } = await cero.get(me.notes, { title: 'first', reverse: true, limit: 20 })
cero.watch(me.notes, {}).on('data', ({ data }) => console.log(data))
const { data: status } = await cero.get(room.status) // { role, writable, epoch, suspended, behind, version, nearby, topic, owed }
```

- `get(ref)` lists, `get(ref, id)` fetches one, `get(ref, { field })` filters. Queries: equality on
  fields, `gt` / `gte` / `lt` / `lte` on the id, `reverse`, `limit`, `offset`, `total`, `search` with
  optional `fields`. There is no sort: sort in memory.
- `watch(ref, query)` streams the same shape as `get`: the result now and after every change, local or remote.
  With `changes: true` in the query each item also carries `changes`, the `{ prev, next }` rows
  that changed since the item before, and `reset` on the first.
- `status` is this device's view of a context: `writable` and `role` turn `false` / `null` when you
  are removed, `suspended` follows `cero.suspend(me)` / `cero.resume(me)` (the app's background and
  foreground), `behind` asks for an app update (a device behind in its root is behind in every
  handle), `version` is the app version the handle is at. `cero.activate(room)` ranks the handle on screen first
  on the swarm.
- Bluetooth is only a transport, always there with the radio off: `cero.discover(me)` turns it on
  from the app's own setting at every start, `cero.discover(me, true, { topic })` narrows it to a
  topic within the channel. Joins, sync and recovery run over it unchanged.

## Apps with a UI

```js
// Worker
import { serve } from './spec/worker.js'
const server = await serve(ipc, { storage: './data', onlog: (entry) => logger[entry.level](entry) })
```

```js
// UI
import { cero } from './spec/client.js'
const held = await cero.peek(ipc)
const me = await cero(ipc, { onerror: handleError })
```

`peek` returns `null` on a new store without creating an identity. Reuse the same pipe.
Pass `{ phrase }` to recover, `{ invite, onpairing }` to link or neither to create.
Both generated entry points come from the same build. With a runtime spec use
`@cero-base/cero/client` and `@cero-base/cero/server` and pass `spec` after `ipc`.
Keep `hook`, `tx`, `derive` and `receive` in the worker. Match errors on `err.code`.
The optional `onlog` receives structured events. With `logs: 100` on the worker, read or watch
`me.logs` using `{ level: cero.LOGS.WARN }`. The bounded history lives in memory, including
when read over IPC. Use `cero.LOGS.CRITICAL` for fatal failures. Catch startup failures in the
app and monitor worker exits. Keep private messages, reasons and `stack` from `onerror` out
of telemetry. Check `cero.SETUP.READY`, `RECOVERING` and `LINKING` when reopening.

## Optional services

- Pass `mirrors` for encrypted offline delivery and `relays` to connect peers that cannot reach each other directly.
- Use `[...bundled, pulse(key)]` to sync closed rooms while the app runs.
- For mobile notifications when the app is closed, configure a mirror with `PUSH_GATEWAY_KEY`.
  Deploy the gateway from `services/push` or the mirror's optional `push` profile.
  Keep Firebase credentials on the gateway. See [push notifications](references/network.md#push-notifications).

## Where to read

| Task                                                                 | Page                                       |
| -------------------------------------------------------------------- | ------------------------------------------ |
| A first app running in two terminals                                 | [quickstart](references/quickstart.md)     |
| Field types, singles, collections, handles, local, indexes           | [schema](references/schema.md)             |
| Writes, queries, watch, hooks, batches, files                        | [data](references/data.md)                 |
| Handles, invites, confirming joins, roles, removing, leaving         | [sharing](references/handles.md)           |
| The phrase, a second device, recovery, restore                       | [your devices](references/identity.md)     |
| Mirrors, relays, Pulse, push notifications, Bluetooth and versions   | [network](references/network.md)           |
| A worker behind an Electron or Expo UI, the examples                 | [apps](references/apps.md)                 |
| Your business logic: your own operators                              | [operators](references/operators.md)       |
| Rules every device enforces: hooks, actions, extensions              | [extensions](references/extensions.md)     |
| Calls in a room: dial, ring, media, mute, share a screen, leave, end | [calls](references/calls.md)               |
| What happens offline, on a join, on a removal, on recovery           | [how it works](references/how-it-works.md) |
| Every export and option                                              | [api reference](references/api.md)         |
| Every error code                                                     | [errors](references/errors.md)             |
| Testing an app                                                       | [testing](references/testing.md)           |

Copy the whole `skills/cero` folder; nothing points outside it.
