---
name: cero
description: >-
  How to build decentralized peer-to-peer apps with Cero (@cero-base/cero), the
  SDK of Cero Base. Use for any task on a project that depends on @cero-base/*:
  designing a schema, reading and writing data, handles and invites, roles,
  confirming joins, multi-device identity and phrase recovery, apps with a UI
  over a Bare worker or worklet, extensions and hooks, calls, mirrors and
  Bluetooth, testing, or "build a p2p app with cero".
---

# Cero

Cero Base is a toolkit for decentralized peer-to-peer apps: each device stores its own data and
exchanges encrypted updates with other devices, with no app server. Apps use Cero
(`@cero-base/cero`); Core (`@cero-base/core`) holds lower-level primitives and `@cero-base/tools`
helps in local development. All run on Node.js and Bare.

Start with [the quickstart](references/quickstart.md).

## Words

- **spec**: the `spec/` folder `build()` writes from your schema.
- **context**: `me` (you, your devices, your rooms) or a handle. Verbs live on `cero`, not here.
- **handle**: a space shared with others, with its own members, data and key, such as a room.
- **ref**: names data on a context: `me.notes`, `room.messages`, `me.room`.
- **single**, **collection**: one row; rows by `id`.
- **action**: a named write with no row. Its `after` hook does the work.
- **hook**: a rule every device runs inside each write.
- **extension**: a module that adds schema and hooks.
- **operator**: your function, run in the worker as one UI request.

## Three files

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

## Which verb

| Job                                | Call                                                                                   |
| ---------------------------------- | -------------------------------------------------------------------------------------- |
| Create, join or reopen a room      | `cero.open(me.room, { name })`, `{ invite }` or `{ id }`: exactly one                  |
| List your rooms                    | `cero.get(me.room)`                                                                    |
| Add or replace a row               | `cero.put(ref, row)`                                                                   |
| Change some fields                 | `cero.set(ref, { id, ...fields })`; on a single, `cero.set(me.profile, fields)`        |
| Delete a row                       | `cero.del(ref, id)`                                                                    |
| Read one row, query, follow        | `cero.get(ref, id)`, `cero.get(ref, query)`, `cero.watch(ref, query)`                  |
| Keep a file here for offline       | `cero.download(room.files, file)`                                                      |
| Commit writes together             | `cero.tx(room, async (batch) => …)`, writing through `batch.messages`                  |
| Run an action                      | `cero.call(room.promote, data)`                                                        |
| Enforce a rule on every device     | `cero.hook(ref, { before, after })`                                                    |
| Invite someone                     | `cero.invite(room, opts)`                                                              |
| Answer a join request              | `cero.accept(room, request)`, `cero.decline(room, request, { reason })`                |
| Withdraw an invite                 | `cero.revoke(room, invite)`                                                            |
| Cancel your waiting join           | `cero.cancel(me, invite)`                                                              |
| Remove a member, or rotate the key | `cero.del(room.members, id)`, `cero.rotate(room)`                                      |
| Close a room here, or leave it     | `cero.close(room)`, `cero.leave(room)`                                                 |
| Check a directory before opening   | `cero.peek(dir, spec)`                                                                 |
| Show the recovery phrase           | `cero.reveal(me)`                                                                      |
| Link your own device               | `cero.invite(me)`, then `cero.accept(me, request)`                                     |
| Replace this device's identity     | `cero.switch(me, { phrase })` or `{ invite, onpairing }`                               |
| Remove this device                 | `cero.erase(me.device)`                                                                |
| App to background and back         | `cero.suspend(me)`, `cero.resume(me)`                                                  |
| Prioritize the room on screen      | `cero.activate(room)`                                                                  |
| Bluetooth on or off                | `cero.discover(me, on, { topic })`                                                     |
| Mail                               | `cero.derive(secret)`, `cero.send(me, address, value)`, `cero.receive(me, secret, fn)` |
| Calls                              | `cero.calls.dial`, `mute`, `share`, `decline`, `leave`, `end`                          |

## Results

- One row resolves `{ data }`, `null` on a miss. A list resolves
  `{ data, size, limit, offset, total }`. `total` is `null` when Cero skips the count, and
  `total: true` forces one.
- `del`, `call`, `accept`, `decline`, `leave` and `close` resolve `undefined`. `revoke` and
  `cancel` resolve `true` when they took effect. `rotate` resolves `{ epoch }`.
- Shared collection rows add `id`, `index`, `createdAt`, `createdBy`, `updatedAt`, `updatedBy`.
  Edits keep the first four. `createdBy` can be `null`.
- A `t.file` field reads as `{ id, type, size, url }`. Pass it back to `set` to keep it, or `null`
  to clear it. `files: t.extend({ metadata: t.json })` adds file metadata.
- Match errors on `err.code`.

## Rules

1. **Open against the built spec**, never the raw schema: `spec/index.js` in process,
   `spec/worker.js` in the worker, `spec/client.js` in the UI.
2. **Rebuild over the committed `spec/`**, which records where each field is stored. Removing,
   renaming or retyping a field fails the build, as does a new `t.required` field on a shipped
   collection.
3. **Hold back with `t.later(...)`** what older devices must not write yet. A later release without
   the mark turns it on once an owner's or admin's device opens the handle. Check
   `cero.supports(room.notes, 'due')` first: an early write throws `UNSUPPORTED`.
4. **`put` replaces, `set` merges.** `put` with an existing `id` clears omitted optional fields.
   `set` merges over the stored row; when two devices set one row at once, the last applied wins.
   `put` on a single throws `INVALID`.
5. **Use the facade**: `cero` from `@cero-base/cero`, `./spec/client.js` in a UI, or
   `@cero-base/cero/extensions` in extension and operator modules. No aliased imports.
6. **Register hooks in an extension's `setup(me)`** on a type ref, such as `me.room.messages`, so
   every device has them before any write applies. A hook reads only its `ctx`, never a clock,
   random numbers or device state, and writes with `ctx.put`, `ctx.set` and `ctx.del`: the
   imported verbs throw `INVALID` there. `row` is `null` on a delete. A `false` from `before`, or a
   throw, refuses the write everywhere and the writer gets `REFUSED`.
7. **An action is its `after` hook.** `cero.call(room.promote, args)` runs what
   `cero.hook(me.room.promote, { after })` registered, on every device, or throws `INVALID`.
8. **Register extensions once.** A module path, `build('./spec', schema, { extensions: '../extensions.js' })`,
   reaches every process. An inline list goes to `build` and again to
   `cero(dir, spec, { extensions })` or `serve(ipc, { storage, extensions })`. No option means the
   bundled pair, which adds `me.profile`. `[...bundled, mine]` keeps them and `[]` drops them. Names
   must be unique. `setup` and `open` may be async and return a cleanup.
9. **An operator is one UI request.** Register `{ operators: '../operators.js' }` at build time, or
   pass `{ operators }` at build and startup. Import `operators` from the generated client and
   call `operators.upload(me, file)`. Group its writes with `cero.tx`. Rules for every device
   belong in hooks.
10. **`hook`, `tx`, `derive` and `receive` run in the worker** or in process, never in the UI.
11. **Queries filter, they do not sort**: equality on fields, `gt`, `gte`, `lt`, `lte` on `id`,
    `reverse`, `limit`, `offset`, `total`, `search` with optional `fields`. Sort in memory.
12. **Stop what you start.** A watch ends with its context, or sooner with `stream.destroy()`,
    `break`, or `{ signal }` as its third argument. Shut down with `await cero.close(me)`.
13. **A phrase recovers, it never creates.** `cero(dir, spec)` in an empty directory creates an
    identity. With `{ phrase }`, one of the user's devices must be online with the same `channel`
    and `mirrors`. Each pairing step, linking included, waits `pairing.timeout` (30 s; `0` for no
    limit), then rejects with `TIMEOUT`.
14. **Bare has no Node globals.** Import `fs`, `path` and `crypto` with no `node:` prefix and map
    them in package.json `imports`: `"fs": { "bare": "bare-fs", "default": "fs" }`.

## Reading

```js
const { data, total } = await cero.get(me.notes, { title: 'first', reverse: true, limit: 20 })
const { data: status } = await cero.get(room.status) // { role, writable, epoch, suspended, behind, version, nearby, topic, owed }
```

- A watch sends what `get` returns, now and after every change. With `changes: true`, each item
  also has `changes`, the `{ prev, next }` rows changed since the last item; the first has `reset`.
- In `status`, `writable` turns `false` and `role` `null` once you are removed. A nonzero `behind` means a newer
  app wrote here: reads go on, writes throw `BEHIND`. A root behind is behind in every handle.
- Every context has `members`, `devices`, `invites`, `requests`, `handles`, `files` and `status`.
  Only `me` has `nearby`, `topics` and `logs`.

## Sharing

- Invite `role` is `owner`, `admin`, `member` (default) or `reader`, at most your own. `ttl` sets a
  lifetime, `reuse: true` admits many joiners at `member` or below, and `confirm: true` holds joins
  in `room.requests`, listed with `{ status: cero.STATUS.ASKING }`.
- `cero.revoke` takes the code or its `room.invites` row id. A removal rotates the key before `del`
  resolves.
- `cero.invite(room, { to, from, ttl })` lets in `to`, a member id, through `from`, a handle you
  share; the room appears in their list unasked. A same-role retry returns `null` once delivered,
  while they join or once they are in. Revoke by the id in `cero.get(room.invites, { to })`.
- `cero.open` with an invite rejects with `TIMEOUT` after 30 s, but the join goes on across
  restarts: watch `me.room` with `{ status: [ASKING, JOINING, IN] }` from `cero.STATUS`. A newer invite replaces the older request.
- `cero.get(me.room)` takes `{ status }`, a code or an array; an id reads any stage. Ended rows
  (`DENIED`, `EXPIRED`, `REMOVED`, `CANCELLED`) clear after two days, or with `cero.del(me.room, id)`.
- The last owner must promote someone before leaving a shared room, or `leave` throws `INVALID`.

## Devices

- A new identity has 12 words, or 24 with `identity: { words: 24 }`. Show `cero.reveal(me)` once.
  A linked device has no phrase.
- To link, run `cero(dir, spec, { invite, onpairing })` on the new device, then accept its
  `me.requests` row once the user compares request ids.
- A new device opens no rooms itself: open each by id from `cero.get(me.room)`.
- `cero.peek` reads `null` for a new store, `cero.SETUP.READY` for an identity, and `RECOVERING` or
  `LINKING` while setup waits for another device. Reopen to resume.
- `cero.set(me.devices, { id, name })` renames a device. `cero.del(me.devices, id)` removes a lost
  one everywhere and blocks its key. `cero.erase` refuses your last device.
- A successful `cero.switch` deletes the old local store: confirm first, keep the returned `me`.

## Mail and calls

- Share the address from `cero.derive(secret)`; receivers keep the secret. For a live push, import
  `verify` from `@cero-base/cero/push`.
- Add `calls()` from `@cero-base/cero/extensions` to the extensions.
  `cero.calls.dial(room, { stream })` returns a `line`. `mute(line.audio)` mutes (`false` unmutes),
  `share(line.screen, stream)` shares (`null` stops), `decline(room, ring)` declines a ring from
  `me.local.rings`, `leave(line)` leaves here and `end(line)` ends it for everyone.
- `cero.get(line.call)` reads the call. Filter `line.peers` with
  `{ status: cero.STATUS.CONNECTED }`, and `room.calls` with `{ endedAt: 0 }` (ongoing) or
  `{ status: cero.STATUS.ANSWERED }`. Peer rows carry `memberId`; participant rows `callId`,
  `memberId`, `seenAt`; rings `rungBy`, `rungAt`, `expiresAt`.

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

- Reuse the pipe from `peek`. Pass `{ phrase }` to recover, `{ invite, onpairing }` to link, or
  neither to create.
- Startup options (`storage`, `bootstrap`, `mirrors`, `logs`, `handles`…) go on `serve`. The UI
  passes only `phrase`, `invite`, `onpairing`, `onerror`, `push` and `webrtc`.
- With a spec chosen at runtime, import from `@cero-base/cero/server` and `@cero-base/cero/client`
  and pass `spec` after `ipc`.
- With `logs: 100` on the worker, read `me.logs`, as with `{ level: cero.LOGS.WARN }`.
  `cero.LOGS.CRITICAL` marks fatal failures. Keep `onerror` messages, reasons and `stack` out of
  telemetry, and watch for worker exits.

## Network

- `channel`: only devices on the same channel connect. `mirrors`: always-on peers that keep your
  rooms' encrypted data while you are offline. `relays`: forward traffic between peers that cannot
  connect directly.
- `[...bundled, pulse(key)]` brings closed rooms up to date while the app runs.
- Push to a closed mobile app: `{ push: true }` on a collection, and a mirror whose
  `PUSH_GATEWAY_KEY` names a gateway (`services/push`) holding the Firebase credentials. See
  [push notifications](references/network.md#push-notifications).
- Bluetooth carries the same joins, sync and recovery. Cero does not save the setting: call
  `cero.discover(me)` at every start while the user has it on.

## Where to read

| Task                                                         | Page                                       |
| ------------------------------------------------------------ | ------------------------------------------ |
| A first app in two terminals                                 | [quickstart](references/quickstart.md)     |
| Field types, singles, collections, handles, local, indexes   | [schema](references/schema.md)             |
| Writes, queries, watch, hooks, batches, files                | [data](references/data.md)                 |
| Handles, invites, confirming joins, roles, removing, leaving | [sharing](references/handles.md)           |
| The phrase, a second device, recovery, restore               | [your devices](references/identity.md)     |
| Mirrors, relays, Pulse, push, Bluetooth, versions            | [network](references/network.md)           |
| A worker behind an Electron or Expo UI                       | [apps](references/apps.md)                 |
| Your own operators                                           | [operators](references/operators.md)       |
| Rules every device enforces: hooks, actions, extensions      | [extensions](references/extensions.md)     |
| Calls: dial, ring, media, mute, share a screen, leave, end   | [calls](references/calls.md)               |
| What happens offline and on a join, removal or recovery      | [how it works](references/how-it-works.md) |
| Every export and option                                      | [api reference](references/api.md)         |
| Every error code                                             | [errors](references/errors.md)             |
| Testing an app                                               | [testing](references/testing.md)           |

Copy the whole `skills/cero` folder; nothing points outside it.
