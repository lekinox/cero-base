# API reference

[Docs](README.md) · Previous: [How it works](how-it-works.md) · Next: [Errors](errors.md)

[Upgrade to 4.0](#upgrading-from-311) · [Startup options](#cerodir-spec-opts) · [Built-in refs](#builtin-refs) · [Row status](#row-status) · [Worker and UI](#generated-entry-points) · [Push](#cero-baseceropush) · [Errors](errors.md)

Use a **ref** to tell each verb which data to work on. In this example, `me.room` refers to
your list of rooms and `room.messages` refers to the messages in one room.

```js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js' // written by build(), see Schema

const me = await cero('./data', spec, { name: 'laptop' })
const room = await cero.open(me.room, { name: 'general' })
await cero.put(room.messages, { text: 'hi' })
const { data } = await cero.get(room.messages, { limit: 20 })
```

Use `get` for one row, `put` to replace it and `set` to edit fields. Each returns `{ data }`.
A missing row has `data: null`. `del` resolves to `undefined`. A collection
read returns `{ data, size, limit, offset, total }`. Ask for `total: true` when you need the
exact count. [Watch](#watch) takes the same query and sends results as the data changes.

## The package

Import `{ cero, t }` from `@cero-base/cero`. Start with `cero(dir, spec, opts)` and use
`cero.get`, `cero.set` and the other verbs below. Each is also a named export.
`STATUS` contains numeric row and connection states, `SETUP` gives the possible results of `peek`
for an existing store, and `LOGS` gives the four event levels. Import them by name or read
`cero.STATUS`, `cero.SETUP` and `cero.LOGS` in the worker and UI.

| Task                                            | Verbs on `cero`                                                                       |
| ----------------------------------------------- | ------------------------------------------------------------------------------------- |
| [Data](#data)                                   | `get`, `set`, `put`, `del`, `watch`                                                   |
| [Sharing](#handles)                             | `open`, `close`, `invite`, `accept`, `decline`, `revoke`, `cancel`, `leave`, `rotate` |
| [Identity](#devices)                            | `peek`, `reveal`, `switch`, `erase`                                                   |
| Actions and [hooks](#hooks)                     | `call`, `hook`, [`tx`](#tx), `supports`                                               |
| [Networking and app lifecycle](#app-and-device) | `activate`, `discover`, `suspend`, `resume`                                           |
| [Mail](#mail)                                   | `derive`, `send`, `receive`                                                           |

The optional [calls extension](calls.md) uses `cero.calls.dial`, `mute`, `share`, `decline`,
`leave` and `end`. The [runnable example](https://github.com/lekinox/cero-base/blob/main/packages/cero/example/verbs.js)
exercises all 29 verbs and all six call controls on a private test network.

### Upgrading from 3.11

Cero 4 changes the stored format, replication contract and IPC protocol. Keep a backup of
the 3.x store and spec. Build the 4.x spec in a new folder, start with a separate data directory
and upgrade the worker, UI and cooperating peers together. There is no automatic migration
of 3.x data. Use the old app to export anything you need before switching.
For later builds of the same 4.x app, keep the generated directory so the builder can track its contract.

Unknown filters on declared rows reject with `INVALID`.
Shared app collections store `createdBy` and `updatedBy`. Files keep `memberId` for the uploader.
Use `cero.decline(room, request, { reason })` for join requests and `cero.calls.decline(room, ring, { reason })` for calls.

| In 3.11                                                 | Use now                                                                                                          |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `schema(defs)`                                          | Pass the plain object `defs` to `build`. Use `t` for the field types.                                            |
| `connect(ipc, spec, opts)`                              | Import `cero` from `./spec/client.js` and call `cero(ipc, opts)`.                                                |
| `open(ref, code)` or `open(ref)`                        | Use `cero.open(ref, { invite: code })` to join or `cero.open(ref, { name: null })` to create an unnamed room.    |
| `phrase(me)`, `restore(me, phrase)`, `link(me, invite)` | Use `cero.reveal(me)`, `cero.switch(me, { phrase })` or `cero.switch(me, { invite })`.                           |
| `leave(me)`                                             | Use `cero.erase(me.device)` to remove this device and delete local data. Use `cero.leave(room)` to leave a room. |
| `before(ref, fn)`, `after(ref, fn)`                     | Use `cero.hook(ref, { before: fn })`, `cero.hook(ref, { after: fn })` or provide both rules together.            |
| `nearby(me, true)`                                      | Use `cero.discover(me, true)`.                                                                                   |
| `address(secret)`, `inbox(me, secret, fn)`              | Use `cero.derive(secret)` and `cero.receive(me, secret, fn)` for mail.                                           |
| `receive(me, payload)` for a live push                  | Import `verify` from `@cero-base/cero/push`. The closed-app `receive(dir, spec, payload)` stays there.           |
| `profileSync(opts)`, `handleSync(opts)`                 | Import `sync` from `@cero-base/cero/extensions` and use `sync('profile', opts)` or `sync('handles', opts)`.      |
| `dial`, `mute`, `share`, `end`                          | Use the same names under `cero.calls`.                                                                           |
| `unshare(target)`, `deny(room, ring)`                   | Use `cero.calls.share(target, null)` and `cero.calls.decline(room, ring)`.                                       |
| `close(line)`                                           | Use `cero.calls.leave(line)` to leave locally. `cero.calls.end(line)` ends the call for everyone.                |
| `phraseWords: 24`                                       | `identity: { words: 24 }`                                                                                        |
| `pairingTimeout: 0`                                     | `pairing: { timeout: 0 }`                                                                                        |
| `maxIdleOpen: 4`                                        | `handles: { idle: 4 }`                                                                                           |

**Protect local data.** Ask the user before switching to a different identity.
A successful switch replaces the previous local store. Keep the returned `me` and
use its current device for any later erase. Closing `me` leaves the store intact.

## cero(dir, spec, opts)

Cero stores data under `dir/main` and returns `me`. Pass a directory and the spec generated by `build`.
A missing directory argument or spec raises `REQUIRED`. A stale or unbuilt spec raises `INVALID`.

Most apps can use the defaults. Pass only the settings you need. With a worker,
put these settings on `serve` and pass `phrase`, `invite` and `onpairing` on the client.

```js
const me = await cero(dir, spec, {
  identity: { words: 24 },
  pairing: { timeout: 0 },
  handles: { idle: 4 }
})
```

### Identity and storage

| Option            | Default | Meaning                                                                                                                          |
| ----------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `name`            | `null`  | Device name saved on first open.                                                                                                 |
| `isMobile`        | `false` | Marks this device as mobile on first open.                                                                                       |
| `identity.words`  | `12`    | Choose 12 or 24 words for a new recovery phrase. Existing identities keep their phrase.                                          |
| `phrase`          | none    | Recover an identity from a BIP-39 phrase. An existing store accepts only its own phrase. Use `cero.switch` to change identities. |
| `invite`          | none    | Link a fresh store using a device invite. Another device must accept the request. A timeout leaves it pending for the next open. |
| `onpairing`       | none    | Receives the request ID. Show it on both devices before accepting.                                                               |
| `pairing.timeout` | `30000` | Milliseconds per pairing step. Zero waits indefinitely. Interactive approval over IPC always waits for a reply.                  |
| `handles.idle`    | `16`    | Number of unused handles kept open. The least recently used closes first. Zero closes each after its last user lets go.          |
| `storageKey`      | none    | App-managed 32-byte key for the seed, device key, pending joins and local data. Keep it in the OS keychain.                      |

Database keys remain readable in the directory. Keep the entire directory private.
See [Your devices](identity.md) for recovery, approval and timeout behavior.

### Connections

| Option                 | Default        | Meaning                                                                                                                           |
| ---------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `bootstrap`            | public network | Discovery nodes as `[{ host, port }]`. Use a private network for tests. Passing `undefined` keeps the default.                    |
| `channel`              | none           | Peers must share the same channel. Changing it for an existing store raises `CHANNEL_MISMATCH`.                                   |
| `mirrors`              | `[]`           | Mirror keys for syncing encrypted data when devices are online at different times.                                                |
| `relays`               | none           | Relay keys for forwarding encrypted traffic when peers cannot connect directly.                                                   |
| `firewall`             | none           | Return `true` from `(remotePublicKey, payload) => boolean` to refuse an incoming connection. Runs where Cero opens the store.     |
| `presence.active`      | `8`            | Extra handles that search for peers in the background. The root always searches.                                                  |
| `presence.idle`        | `30000`        | Milliseconds a recently used handle keeps its search slot. `handles.idle` counts open handles separately.                         |
| `presence.known`       | `8`            | Devices remembered for direct dialing per handle. Zero disables this.                                                             |
| `presence.connections` | `40`           | Device connection limit.                                                                                                          |
| `bluetooth`            | `{}`           | Set `on`, `topic`, `pipe`, `maxOutbound` or `maxInbound`. Discovery starts off. Peers must use the same pipe (`l2cap` or `gatt`). |

Both mirrors and relays accept string or byte keys. See [Network](network.md) for setup.

### App behavior

| Option       | Default          | Meaning                                                                                                                |
| ------------ | ---------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `extensions` | from the spec    | An inline list of [extensions](#extensions) registered at build time.                                                  |
| `operators`  | from the spec    | The inline map of [operator functions](operators.md) registered at build time. A module path loads them automatically. |
| `webrtc`     | window bindings  | WebRTC bindings where media runs. Pass these to the UI client in a worker app. See [Calls](calls.md).                  |
| `onlog`      | off              | Receives [structured events](errors.md#structured-logs) in process or in the worker.                                   |
| `logs`       | `0`              | Recent events kept in memory. Read or watch `me.logs` locally or over IPC.                                             |
| `onerror`    | redacted console | Receives private background errors. See [Errors](errors.md).                                                           |

## Contexts

`me` and each handle are contexts: they hold state, and every act on one is an operator.

| Member        | On     | Holds                                                                                                                                                                                    |
| ------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`          | both   | `me`: your identity id. A handle: its id. Both z32.                                                                                                                                      |
| `device`      | root   | `{ id, name }`: this device's id in `me.devices`, and the `name` option of this `cero()` call. The stored name is on `me.devices`. `null` on a handle.                                   |
| `type`        | handle | Its handle type, such as `'room'`. `null` on the root.                                                                                                                                   |
| your refs     | both   | One ref per schema entry: `me.todos`, `room.messages`. A handle ref, `me.room`, lists the handles of that type you are in: `{ status }` filters the list, an id reads one at any status. |
| builtin refs  | both   | [Below](#builtin-refs).                                                                                                                                                                  |
| `local.<ref>` | root   | The schema's `local` block: `put`, `set`, `get`, `del` and `watch`, never replicated. No hooks, actions or `tx`.                                                                         |

A ref is `{ ctx, name, kind, type }`, where `kind` is `'collection'`, `'single'`, `'action'` or `'handle'`, or `'lane'` on a [line](#calls). A type ref, `me.room.messages`, names that ref in every handle of the type and carries `type: 'room'`: hooks take it, reads and writes go through a handle's own refs.

### For extensions

An extension's `setup(me)` also reads these, in process only. App code sticks to the operators.

| Member     | On     | Holds                                                                                                 |
| ---------- | ------ | ----------------------------------------------------------------------------------------------------- |
| `identity` | both   | The Core `Identity`: `id`, `publicKey`, `sign`.                                                       |
| `signal`   | both   | An `AbortSignal` that fires when the context closes.                                                  |
| `name`     | handle | The name this device created it with. `sync('handles')` keeps it in step with the handle's `profile`. |

## Builtin refs

Every context carries these, undeclared. `t.extend` adds fields to the first six.

| Ref        | On    | Rows                                                                                                                                                                                                                                                                                                                                                       |
| ---------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `members`  | every | `{ id, role, name, key, createdAt, updatedAt, index }`. `id` is the member's identity id.                                                                                                                                                                                                                                                                  |
| `devices`  | every | `{ id, memberId, name, isMobile, createdAt, updatedAt, index }`: each member's devices.                                                                                                                                                                                                                                                                    |
| `invites`  | every | `{ id, role, expiresAt, reuse, confirm, to, createdAt, index }`. The id is public hex. An expiry of `0` means never. A directed invite names its recipient in `to`.                                                                                                                                                                                        |
| `requests` | every | `{ id, identity, key, invite, role, status, expiresAt, reply, createdAt, index }`. The id names the writer. `identity` and `key` hold the joiner's identity and device keys. `invite` is the invite id in hex. Filter with `{ status: cero.STATUS.ASKING }` for requests awaiting an answer.                                                               |
| `handles`  | every | `{ id, type, key, encryptionKey, name, createdAt, updatedAt, index, status, reason, removedBy, invite, writer }`. Lists default to `cero.STATUS.IN`. A lookup by id returns any status. `writer` identifies the pending request.                                                                                                                           |
| `files`    | every | The file row includes `id`, `name`, `memberId` (uploader), `type`, `size`, `url`, `index`, `createdAt`, `updatedAt` and any [declared fields](data.md#file-metadata). A copy records its source in `from`.                                                                                                                                                 |
| `status`   | every | One row, [below](#status). Read-only.                                                                                                                                                                                                                                                                                                                      |
| `nearby`   | root  | `{ id, device, name, isMobile }`: the devices linked over Bluetooth, one row each: `id` is the person's identity (your own other devices carry yours), `device` a key that stays the same for that device. `name` is their `profile`'s, else theirs in a handle you share and have open here, else `null`; `isMobile` is their device's option. Read-only. |
| `topics`   | root  | `{ id, handle, type, name }`: the push topic of each handle, `id` the string a device subscribes to. Read-only.                                                                                                                                                                                                                                            |
| `logs`     | root  | Read-only [recent events](errors.md#structured-logs). Each has `id`, `createdAt`, `level`, `event` and an optional `code`.                                                                                                                                                                                                                                 |

Cero reserves `status` on every context and `nearby`, `topics` and `logs` on the root.
The app controls how many events Cero retains in memory and whether to persist them elsewhere.

A shared app collection adds `id`, `index`, `createdAt`, `createdBy`, `updatedAt` and `updatedBy`.
`put` and `set` preserve the original id, position, creation time and creator. The latest
authenticated write sets the update time and editor. Times are milliseconds since the Unix epoch.
Local app collections omit the actors. A device's `memberId` identifies its member.

### Row status

Use `cero.STATUS` or the named export `STATUS`. Each value is an integer. Compare explicitly
because `CONNECTING` is zero. A context's `status` ref gives a snapshot of this device's capabilities.
A row's `status` field identifies one stage of its lifecycle.

| Rows                              | Constants in `cero.STATUS`                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `line.peers`                      | `CONNECTING` 0, `CONNECTED` 1, `RECONNECTING` 2                                                                    |
| `room.calls`                      | `RINGING` 3, `ANSWERED` 4, `ENDED` 5, `MISSED` 6                                                                   |
| `room.requests` and `me.requests` | `ASKING` 7, `ADMITTED` 8                                                                                           |
| `members` by id                   | `IN` 10, `LEFT` 12, `REMOVED` 13                                                                                   |
| `me.handles` and handle types     | `ASKING` 7, `JOINING` 9, `IN` 10, `LEAVING` 11, `LEFT` 12, `REMOVED` 13, `DENIED` 14, `EXPIRED` 15, `CANCELLED` 16 |
| `nearby` in `me.status`           | `OFF` 17, `ON` 18, `WAITING` 19, `STARTING` 20, `UNAUTHORIZED` 21, `UNSUPPORTED` 22                                |

For [membership by id](handles.md#check-membership), check `member?.status === cero.STATUS.IN`.
A recorded departure returns `{ id, status, removedBy }`. An unknown id returns `null` in `data`.
The status is computed on individual reads and watches. Lists include only current members.

App rows opt in with `status: t.uint`. Choose the values for your own workflow.
A message with only a `text` field has no status.

### status

| Field       | Value                                                                                                                                                       |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `role`      | Your role here, `null` when you are not a member.                                                                                                           |
| `writable`  | `true` once this device can write here: its admission is in the view, so its own row reads back.                                                            |
| `epoch`     | The key in use, by number: `0` before the first rotation.                                                                                                   |
| `suspended` | `true` between `cero.suspend(me)` and `cero.resume(me)`.                                                                                                    |
| `behind`    | `0`, or the version of a newer app this handle or the root is at: this device reads, and its writes throw `BEHIND`, until it updates.                       |
| `version`   | The version of the app this handle is at, which `cero.supports` answers from. An owner's or an admin's device on a newer app moves it forward.              |
| `nearby`    | The [Bluetooth radio status](network.md) as a numeric `cero.STATUS` value. List devices through `me.nearby`.                                                |
| `topic`     | On a handle, its push topic: the discovery key in hex. The string a device subscribes to for pushes about it.                                               |
| `owed`      | `true` while this device waits for keys it asked the other devices for: it reads and writes on with the keys it holds, and reads the rest once they arrive. |

## Data

| Call                                        | Resolves                               | Notes                                                                                                                                                                                                                                                         |
| ------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.put(ref, row)`                        | `{ data }`                             | Insert a collection row or replace its app fields by id. Omitted optional fields clear. Use `set` for singles.                                                                                                                                                |
| `cero.put(ctx.files, { data, type, name })` | `{ data }` with the full file row      | Upload bytes and any fields declared with `files: t.extend(...)`.                                                                                                                                                                                             |
| `cero.set(ctx.files, { id, ...fields })`    | `{ data }`                             | Edit the name or declared fields. The bytes and uploader stay the same. A missing row returns `{ data: null }`.                                                                                                                                               |
| `cero.set(ref, row, { upsert })`            | `{ data }`                             | Merge supplied fields. A new id inserts a row. With `upsert: false` a miss returns `{ data: null }`. A `t.file` accepts a file id, the resolved file object or `null` to clear it.                                                                            |
| `cero.get(ref)` on a single                 | `{ data }`, the row or `null`          |                                                                                                                                                                                                                                                               |
| `cero.get(ref, id)`                         | `{ data }`, the row or `null`          | On a handle ref, that handle's row in your list.                                                                                                                                                                                                              |
| `cero.get(ref, query)`                      | `{ data, size, limit, offset, total }` | `size` counts rows returned. `limit` defaults to `null` and `offset` to `0`. `total` counts all matches or is `null` if the count was skipped. Ask for `total: true` to force a count.                                                                        |
| `cero.del(ref, id)`                         | `undefined`                            | Delete by id. `cero.del(ref)` clears a single.                                                                                                                                                                                                                |
| `cero.watch(ref, query, { signal })`        | a `Readable`                           | Each item is what `get` returns at that moment; `query` may be an id. [Below](#watch).                                                                                                                                                                        |
| `cero.call(ref, data)`                      | `undefined`                            | Run an action: its `after` hooks are what it does. `INVALID` when it has none on this device.                                                                                                                                                                 |
| `cero.supports(ref, field)`                 | `true` or `false`                      | Whether the handle has turned on a collection, a single or an action held back with `t.later`, or with `field` one of its fields. A write naming one it has not throws `UNSUPPORTED`. `ref` is on `me` or an open handle; a field the ref lacks is `UNKNOWN`. |

A write with a field the schema does not declare, or a row missing a `t.required` field, throws `INVALID` naming the field. Through an index, rows come back ordered by the index fields, then `id`; a range (`gt`, `gte`, `lt`, `lte`) in `id` order, reading only the page; otherwise in insertion order. `me.local` lists in `id` order.

| Query key                | Meaning                                                                                                              |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| any declared field       | Equality, as in `{ done: false }`. A `status` filter also accepts an array of codes. An empty array matches nothing. |
| `offset`                 | Skip this many matches before applying `limit`. Both take nonnegative safe integers.                                 |
| `gt`, `gte`, `lt`, `lte` | Bounds on `id`.                                                                                                      |
| `limit`                  | At most this many rows.                                                                                              |
| `reverse`                | Last first.                                                                                                          |
| `search`                 | Every word must appear in some string field, case and accents ignored.                                               |
| `fields`                 | Restrict search to these fields. Default search skips `id`, `memberId`, `createdBy` and `updatedBy`.                 |
| `total`                  | `true` counts every match even when `limit` filled the page.                                                         |

Omit unused options or pass `undefined`. A status code is a nonnegative safe integer.
`{ status: 4 }`, `{ status: [4] }` and `{ status: [4, 4] }` use the same index when available
and return identical pages, including order and totals. With several distinct codes, Cero
filters rows before applying `offset` and `limit`. The order of codes in the array has no
effect on the row order.

### watch

```js
// me from cero(); render and patch are your UI's
const todos = cero.watch(me.todos, { done: false, changes: true })
for await (const { data, changes, reset } of todos) {
  if (reset) render(data)
  else patch(changes)
}
```

A slow reader gets the latest snapshot. With `changes: true`, `reset` marks the first
snapshot. Later `changes` cover all updates since the previous snapshot. Each change
has `{ prev, next }` with `null` on entry (`prev`) or exit (`next`).

Call `todos.destroy()`, abort the signal or close the context to [stop watching](data.md#follow-changes).

## Handles

Give `open` exactly one of `{ name }`, `{ invite }` or `{ id }`. An empty ID or invite fails with `INVALID` before creating a handle.

| Call                                      | Resolves              | Notes                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.open(ref, { name })`                | the handle            | Create one. Pass `{ name: null }` for an unnamed handle.                                                                                                                                                                                                                                                                                  |
| `cero.open(ref, { id })`                  | the handle            | Open one in your list. `UNKNOWN` when it is not there.                                                                                                                                                                                                                                                                                    |
| `cero.open(ref, { invite })`              | the handle            | Join. [Below](#join).                                                                                                                                                                                                                                                                                                                     |
| `cero.invite(room, opts)`                 | a string or `null`    | Create an invite. With `{ to, from }` Cero delivers it through a shared handle. Repeating a delivered invite for the same role, including during admission or after joining, returns `null`. [Directed invites](handles.md#invite-someone-you-know) covers retry and permission errors. On `me` this creates a [device invite](#devices). |
| `cero.revoke(room, invite)`               | `true` if it was live | Takes the string `cero.invite` returned, or the `id` of its `room.invites` row. Its waiting requests are turned away. Needs remove: `DENIED`.                                                                                                                                                                                             |
| `cero.accept(room, request, { role })`    | `undefined`           | Let in a `room.requests` row. `role` is the invite's by default: above it `INVALID`, above your own `REFUSED`. `EXPIRED` past the invite's `ttl`. On `me`: link it.                                                                                                                                                                       |
| `cero.decline(room, request, { reason })` | `undefined`           | Turn it away: the joiner's `open` rejects with `DENIED` and your `reason` as `err.reason`.                                                                                                                                                                                                                                                |
| `cero.rotate(room)`                       | `{ epoch }`           | Rotate the key: a member removed before it reads nothing written after. A removal by an admin or the owner rotates it as it resolves; this is for any other time. Needs remove: `REFUSED`.                                                                                                                                                |
| `cero.leave(room)`                        | `undefined`           | Remove yourself from its members, drop it from your list on every device and close it here. `INVALID` for the last owner of a handle others are in.                                                                                                                                                                                       |
| `cero.close(ctx)`                         | `undefined`           | Close a handle, or `me` and everything under it. The data stays.                                                                                                                                                                                                                                                                          |
| `cero.cancel(me, invite)`                 | `true` if cancelled   | Cancel a pending join across devices using any invite for that room. The waiting `open` rejects with `CANCELLED`.                                                                                                                                                                                                                         |

`accept` and `decline` require invite permission (`REFUSED`). An unknown or settled request gives `UNKNOWN`.

### Join

```js
const room = await cero.open(me.room, { invite })
```

An existing room opens immediately. A new join moves through `ASKING`, `JOINING` and `IN`.

| Error                        | Next step                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------- |
| `TIMEOUT`                    | After 30 seconds, [watch the join](handles.md#join-a-handle). It continues across restarts. |
| `NETWORK_ERROR`              | Retry with the same invite. A different invite replaces the pending join.                   |
| `DENIED`                     | Read `err.reason` or the row's `reason`.                                                    |
| `EXPIRED` / `INVALID_INVITE` | Ask for a new code.                                                                         |

See [join retries and refusals](handles.md#join-a-handle) and [when rows disappear](handles.md#leave-a-handle).

### Invite options

| Option    | Default           | Meaning                                                                                                         |
| --------- | ----------------- | --------------------------------------------------------------------------------------------------------------- |
| `role`    | `'member'`        | `'owner'`, `'admin'`, `'member'` or `'reader'`. Above your own role: `DENIED`. Anything else: `INVALID`.        |
| `ttl`     | never expires     | In ms, or a duration: `'12h'`, `'2d'`.                                                                          |
| `reuse`   | `false`, one join | `true` lets in any number of joiners, at `'member'` or below (`INVALID` above).                                 |
| `confirm` | `false`           | `true` holds each join in `room.requests` until a member accepts or denies it.                                  |
| `data`    | `null`            | A `Uint8Array` the joiner reads before joining, with `Invite.parse(invite).data` from `@cero-base/core/invite`. |
| `to`      | anyone            | The id of the one member it lets in: a join by anyone else is `DENIED`. With `reuse` or `confirm`: `INVALID`.   |
| `from`    | none              | A handle you and `to` are both in: the invite reaches them there, with nothing sent.                            |

Options that are not a plain object: `INVALID`.

### Roles

| Role     | May                                      |
| -------- | ---------------------------------------- |
| `owner`  | everything; whoever created the handle   |
| `admin`  | write, invite, remove members, set roles |
| `member` | write, invite                            |
| `reader` | read                                     |

Admins and owners can [change a lower-ranked member's role](handles.md#set-roles)
or [remove a member or device](handles.md#remove-a-member). A reader loses write access
immediately. The last owner must transfer ownership before leaving others in the room.

## App and device

| Call                                      | Resolves    | Notes                                                                                                                                                                                                         |
| ----------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.suspend(me)`                        | `undefined` | The app goes to the background: a write no peer has taken yet is given 2 s to reach a connected one, then network, storage and radio pause, and every `status.suspended` reads `true`. `INVALID` on a handle. |
| `cero.resume(me)`                         | `undefined` | The app is back. `INVALID` on a handle.                                                                                                                                                                       |
| `cero.activate(room)`                     | `undefined` | The handle is in use: it ranks first on the swarm, searching and announcing.                                                                                                                                  |
| `cero.activate(room, false)`              | `undefined` | Rank the handle last: on the swarm only while a slot is spare, until something lands in it.                                                                                                                   |
| `cero.reveal(me)`                         | the phrase  | The recovery phrase, 12 or 24 words.                                                                                                                                                                          |
| `cero.discover(me, on = true, { topic })` | `undefined` | Start or stop Bluetooth. Omit `topic` for the startup default. Invalid options throw `INVALID`.                                                                                                               |

[Watch nearby devices](network.md#watch-nearby-devices) or read the list once.

```js
await cero.discover(me, true)
const { data: devices } = await cero.get(me.nearby)
const { data: status } = await cero.get(me.status)
if (status.nearby === cero.STATUS.ON) console.log(devices.length, 'devices nearby')
```

## Calls

[Enable calls](calls.md#add-it) for the handle type first. In the UI, pass a microphone
or camera `MediaStream` when dialing. Media stays in the UI.

```js
const { data: ongoing } = await cero.get(room.calls, { endedAt: 0 })
const line = await cero.calls.dial(room, { stream })
const { data: current } = await cero.get(line.call)
const peers = cero.watch(line.peers, { status: cero.STATUS.CONNECTED })
peers.on('error', (err) => console.error(err.code))
peers.on('data', ({ data }) => renderPeers(data))
```

| Call                                         | Result                                                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `cero.calls.dial(room, { to, stream })`      | Start or join. Returns the same open line per room. [Who rings and dial errors](calls.md#make-a-call). |
| `cero.calls.mute(line.audio)`                | Mute the microphone. Pass `false` to unmute. Use `line.video` for the camera.                          |
| `cero.calls.share(line, stream)`             | Replace camera and microphone, keeping mute settings.                                                  |
| `cero.calls.share(line.screen, stream)`      | Share a screen. Pass `null` to either [share target](calls.md#mute-and-share) to stop sending.         |
| `cero.calls.decline(room, ring, { reason })` | Stop ringing across your devices. The reason appears in `denied`.                                      |
| `cero.calls.leave(line)`                     | Leave locally. The last device ends the call.                                                          |
| `cero.calls.end(line)`                       | End for everyone. Simultaneous calls end it once.                                                      |

Only `dial` returns a line. Other controls resolve with `undefined`.
`line.signal` aborts on close. Mute, share and end then fail with `CLOSED`.

| Read or watch                             | Result                                                                           |
| ----------------------------------------- | -------------------------------------------------------------------------------- |
| `line.call`                               | The current call row or `null`.                                                  |
| `line.peers`                              | [Remote devices](calls.md#follow-a-call), including connection status and media. |
| `line.audio`, `line.video`, `line.screen` | Whether this device is sending on that lane, or `null` after close.              |
| `me.local.rings`                          | [Incoming calls](calls.md#ring) on this device.                                  |
| `me.local.lines`                          | [Rooms to rejoin or leave](calls.md#after-a-crash) after a crash.                |

Direct writes to `room.calls` and `room.participants` fail with `REFUSED`. The extension
uses `callStart`, `callJoin`, `callLeave`, `callEnd`, `callDeny`, `callBeat` and `callLane`.

## Mail

Send to anyone with an address, even without a shared room. Use `me` or an open room
for the same mailbox and identity. Register receivers in the worker or in process.

```js
import crypto from 'hypercore-crypto'

const secret = crypto.randomBytes(32)
const address = cero.derive(secret)
const stop = cero.receive(me, secret, async (data, { id, from, device }) => {
  await saveMessage(id, data, from, device)
})
```

Share only `address`. On the sender's device, call `await cero.send(me, address, data)`.
The call resolves when queued. An invalid address gives `INVALID`.

- **Receiving.** `saveMessage` is app code. Use the message ID to handle retries safely. Cero verifies the sender and device and drops invalid signatures.
- **Stopping.** Use `await stop()` or pass `{ signal }` as the fourth argument to `receive`. An interrupted message can return after restart. Handled IDs are remembered for 30 days.
- **Delivery.** Sending retries across restarts until a device or mirror stores the message. A mirror returns the newest 32 waiting messages per address.
- **Storage.** Both ends keep copies by default. Pass `{ keep: false }` as the fourth argument to erase the local copy after delivery or handling. Interrupted reads and mirror copies can persist.

Every device with the secret can receive. If the sender deletes its copy after the
first delivery, late devices can miss the message. Save shared results in a handle.

## tx

```js
const count = await cero.tx(room, async (batch) => {
  const { data } = await cero.get(batch.messages)
  await cero.put(batch.messages, { text: 'one' })
  await cero.put(batch.messages, { text: 'two' })
  return data.length
})
```

- `cero.tx(ctx, fn)` commits the writes made through `batch` together and returns the result of `fn`. If the callback throws or a write is refused, the batch is discarded.
- Accept the batch argument and await every write inside the callback. A missing argument, a late write or a call to `rotate` inside the batch raises `INVALID`.
- Reads see committed rows. Partial edits to the same row combine in submission order. Writes made directly through `room` commit independently, and other writers can commit while the callback runs.
- Run `tx` in the worker or in process. The IPC client cannot send callbacks.

## Hooks

```js
// extensions.js, for the room type in Schema types below
import { cero, bundled } from '@cero-base/cero/extensions'

const rules = {
  setup(me) {
    cero.hook(me.room.messages, {
      before: ({ op, row }) => {
        if (op !== 'del' && !row.text) return false // refused on every peer
      }
    })
    cero.hook(me.room.react, {
      after: ({ row, put }) =>
        put(me.room.reactions, { messageId: row.messageId, emoji: row.emoji })
    })
  }
}

export const extensions = [...bundled, rules]
```

TypeScript extensions can import `HookContext`, `Context`, `Ref`, `Row`, `SingleResult`,
`ListResult` and `Line` as types from `@cero-base/cero/extensions`.

Use `cero.hook(ref, { before, after })` on a shared collection, single or action. Passing a handle itself, a local table or a live ref such as `me.logs` throws `INVALID`. The returned function removes just that registration. Calling it again has no effect. Hooks run on every peer inside the write transaction. Register hooks in an extension's `setup` on a type ref, as above, so every device and worker runs the same rules on every handle of the type before any op applies. A hook added later sees only the ops applied after it.

| Call                                         | Returns   | Notes                                                                                                                                     |
| -------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.hook(ref, { before: fn }, { signal })` | a remover | Runs before a write or action lands. Return `false` to refuse it; change `ctx.row` to change what lands.                                  |
| `cero.hook(ref, { after: fn }, { signal })`  | a remover | Runs after it lands, in the same transaction: derive rows with `ctx.put`, `ctx.set`, `ctx.del`. On an action, it is what the action does. |

| `ctx`                      | Holds                                                                                                                                                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `op`                       | `'put'`, `'set'`, `'del'`, or the action's name. `cero.set` on a collection is an upsert and applies as `'put'`, unless `{ upsert: false }`.                                                                 |
| `name`                     | The ref's name.                                                                                                                                                                                              |
| `row`                      | The row being written, merged with the stored one on a `'set'`; `null` on a `'del'`; an action's data.                                                                                                       |
| `existing`                 | The stored row, or `null`.                                                                                                                                                                                   |
| `id`                       | The row's id, on a collection.                                                                                                                                                                               |
| `memberId`, `role`         | Who writes. `null` on a builtin until the writer is a member: a join, a claim, a handle's first write.                                                                                                       |
| `device`                   | The writer's device, its id in `devices`.                                                                                                                                                                    |
| `ts`                       | The op's time, in ms, the same on every peer.                                                                                                                                                                |
| `get`, `put`, `set`, `del` | Pass a ref name or ref. Writes use the writer’s rank and `own` permissions. Shared app rows preserve `createdBy` and record the current writer in `updatedBy`. `put` returns `{ data }` with the stored row. |

- A `false` from `before`, or a throw from either, refuses the op on every peer: the writer's call rejects with `REFUSED` (`err.rule` is `'hook'`, in process) and its whole batch is dropped.
- A ctx write the writer may not make refuses the whole op, like a throw.
- A hook on `me.room.files` applies to file metadata in every room of that type. Refusing the write leaves the file list and related rows unchanged.
- Hooks fire on the builtin refs too: a join is a `'put'` on `members`, `devices` and `requests`, a role change a `'set'` on `members`, a removal a `'del'`. A hook that writes on every join checks `ctx.role` first, or it refuses the joins of readers.
- A hook is deterministic: it reads `ctx` only, never a clock, random numbers or device state. The imported operators throw `INVALID` inside it: use the ones on `ctx`.
- Not on a client: hooks take functions, so they run in the worker.

## Devices

```js
// on a device of yours
const invite = await cero.invite(me) // show it, a QR code or a link
for await (const { data } of cero.watch(me.requests, { status: cero.STATUS.ASKING })) {
  for (const request of data) await cero.accept(me, request) // once the user compared request.id
}

// on the new one: the same identity, no phrase on it
const phone = await cero('./data', spec, { invite, onpairing: (id) => show(id) })
```

| Call                                     | Resolves             | Notes                                                                                                                                                                     |
| ---------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.invite(me)`                        | the invite, a string | For one device, confirmed by hand, two hours by default: `{ ttl }` sets it. It carries your identity's public key, which the new device checks its link against.          |
| `cero.accept(me, request)`               | `undefined`          | Link the device of a `me.requests` row: this device attests its key, and every device of yours replies with the root's keys. `UNKNOWN` for a request already settled.     |
| `cero.decline(me, request, { reason })`  | `undefined`          | Turn it away: its `cero()` rejects with `DENIED`.                                                                                                                         |
| `cero.switch(me, { invite, onpairing })` | the new `me`         | The same link from an app already open: see [Switch to another identity](identity.md#switch-to-another-identity).                                                         |
| `cero.reveal(me)`                        | the phrase           | On the device that created the identity, or recovered it with the phrase. A linked device has none: `INVALID`.                                                            |
| `cero.set(me.devices, { id, name })`     | `{ data }`           | Name a device: each of your devices names itself and any other of yours that is not removed. Only `name` changes on another's row; a device of someone else is `REFUSED`. |
| `cero.erase(me.device)`                  | `undefined`          | Remove this device and erase its local store. The last device is protected.                                                                                               |
| `cero.del(me.devices, id)`               | `undefined`          | [Remove a lost device](identity.md#remove-a-device) and block its key. The root and affected open handles rotate keys.                                                    |

## Recovery

Check the directory before opening it. Pass the same `storageKey` to both calls for an encrypted store.

```js
const setup = await cero.peek('./data', spec)
const me = await cero('./data', spec, { phrase: setup ? null : phrase })
```

| `setup`                                        | On launch                                                                          |
| ---------------------------------------------- | ---------------------------------------------------------------------------------- |
| `null`                                         | Create, recover or link. Here `phrase` is user input or `null` for a new identity. |
| `cero.SETUP.READY`                             | Reopen the existing identity.                                                      |
| `cero.SETUP.RECOVERING` / `cero.SETUP.LINKING` | Resume without resending credentials.                                              |

### Switch an open app

Confirm before [switching identities](identity.md#switch-to-another-identity). A successful
switch to a different identity **deletes the old local data**, including keys and handles.
Keep the returned `me`. A failed switch preserves the old store.

| Call                                     | Behavior                                                                                                                                                   |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.switch(me, { phrase })`            | Recover from another device. The same identity returns `me` unchanged. A missing or invalid phrase gives `REQUIRED` or `INVALID`.                          |
| `cero.switch(me, { invite, onpairing })` | Link without a phrase. `onpairing` receives the request ID. Approval can take until expiry. An invalid or refused link gives `INVALID_INVITE` or `DENIED`. |

`pairing.timeout` bounds recovery or registration after approval (`TIMEOUT`).
Closing `me` or starting a replacement switch can interrupt the wait (`CLOSED`).

## Extensions

An [extension](extensions.md) can provide a name and any of these fields. Passing a
function alone is shorthand for `{ setup: fn }`.

- **`schema`** adds refs or extends a built-in with `t.extend`. Use an object or a
  function that receives the app's handle types. App declarations take precedence.
- **`setup(me)`** runs once per root. Register hooks here so they see the first write.
  Operators called during setup wait for the root to open.
- **`open(handle)`** runs when this device creates, joins or reopens a handle.
  Concurrent opens of the same handle share one initialization.

Both callbacks can be async. Return a cleanup function or an object with `close()`.
Cero waits for initialization before returning the context and for cleanup when closing it.

| Where the list goes                                      | What runs                                                                                                                                           |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `build(dir, schema, { extensions: '../extensions.js' })` | A module path, relative to `dir`, exporting `extensions`. The schema folds in and the spec imports the module, so every process runs the same list. |
| `build(dir, schema, { extensions })`                     | Folds the schema and records the list's names. Pass the same list to `cero(dir, spec, { extensions })`: without one, `cero()` throws `INVALID`.     |
| `build(dir, schema, { extensions: [] })`                 | None, at build and at open.                                                                                                                         |
| neither                                                  | the bundled sync extensions.                                                                                                                        |

## @cero-base/cero/build

```js
import { build } from '@cero-base/cero/build'
import { schema } from './schema.js' // your plain object of declarations

await build('./spec', schema, { extensions: '../extensions.js' })
```

Run `build(specDir, schema, { ns, extensions, operators })` after changing the schema or operator names.
It writes `index.js` with named exports `spec`, `meta` and `operators`. The `ns` prefix for schema IDs defaults
to `'cero'`.

A build fails with `INVALID` if you reuse a [reserved name](schema.md#reserved-names),
apply `t.extend` to a custom ref or redeclare a built-in field.

### Generated entry points

| Module             | Use                                                                     |
| ------------------ | ----------------------------------------------------------------------- |
| `./spec/index.js`  | Import `spec` for `cero(dir, spec, opts)` in process.                   |
| `./spec/worker.js` | Import `serve` and call `serve(ipc, { storage, onlog })`.               |
| `./spec/client.js` | Import `cero` and call `cero.peek(ipc)` or `cero(ipc, opts)` in the UI. |

Import `operators` from `./spec/client.js` in the UI or `./spec/index.js` in process.
Register a module with `{ operators: '../operators.js' }` or pass `{ operators }` at
build and startup. See [Operators](operators.md) for a complete example.

Build both sides together. The worker checks the generated spec signature during startup.
A mismatch rejects with `INVALID`. For a spec selected at runtime, the following two
package entry points also accept it explicitly.

## @cero-base/cero/server

```js
import { serve } from '@cero-base/cero/server'

// ipc: the worker's end of the pipe to the UI; spec from build()
const server = await serve(ipc, spec, { storage: './data', name: 'laptop' })
```

`serve(ipc, spec, opts)` returns a ready `Server` connected to the UI by a two-way
stream. Set `opts.storage` to the data directory. Omitting it throws `REQUIRED`.
Cero receives the remaining options.

- **New store.** The first client chooses how to create or recover the identity.
- **Existing store or unfinished setup.** The worker opens it immediately. Connecting
  clients wait. If opening fails, `onerror` receives the error and the next connection retries.
- **Background errors.** Each connected client receives them. When no clients are
  connected, they go to the worker's `onerror`.

## @cero-base/cero/client

```js
import { cero } from '@cero-base/cero/client'

// The UI can check the store before starting a new identity.
const held = await cero.peek(ipc, spec)
const me = await cero(ipc, spec, { onerror: (err) => console.error(err.code) })
```

`cero.peek(ipc, spec)` checks the store without creating an identity. Reuse that
connection for `cero(ipc, spec, opts)`. On first launch, choose how to start.

| Goal                | Client options                                |
| ------------------- | --------------------------------------------- |
| Create an identity  | Omit `phrase` and `invite`.                   |
| Recover an identity | Pass `{ phrase }`.                            |
| Link a new device   | Pass `{ invite }` and optionally `onpairing`. |

To change an existing identity, use `cero.switch`. The package also exports `t`,
`Client` and the supported verbs.

**What runs where?**

- **UI.** A root exposes `id`, `device`, `local` and its refs. A handle exposes `id`,
  `type`, `name` and its refs. A line exposes `id`, `signal` and its refs. Pass `webrtc`
  to supply a WebRTC implementation. Media streams stay in the UI, where `share` and
  `mute` act on the tracks immediately.
- **Worker.** Keep `hook`, `tx`, `derive` and `receive` here. Other supported verbs use
  the same operators and return values as in-process calls. The UI can read `status`,
  `nearby` and `requests` and call `cero.reveal(me)`. Open rooms from the root.
  Opening a handle from inside another handle returns `UNSUPPORTED`.
- **Errors.** Failed operations reject in the UI. Background errors reach `onerror`.
  Both carry a `level` and, when available, `message`, `stack`, `code`, `reason`,
  `rule` and `fatal`. Keep these private. Use [structured logs](errors.md#structured-logs)
  for diagnostics.

## @cero-base/cero/extensions

```js
import { cero, sync, bundled, calls, pulse } from '@cero-base/cero/extensions'
```

Use this entry point in an extension bundled with a spec. It exports `cero`, `t`, `bundled` (the two default sync extensions), `extensionsOf(spec, list)`, `operatorsOf(spec)` and the factories below. The named `calls` export creates the extension. Use `cero.calls` for call controls.

| Extension                     | Declares                                                                  | Does                                                                                                                                                                                       |
| ----------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sync('profile', { fields })` | a root `profile` single, `{ name, ...fields }`, and `fields` on `members` | Mirrors your `profile` onto your member row in every handle you are in, on open and on every change; a change reaches the handles closed on this device in the background.                 |
| `sync('handles', { fields })` | `fields` on `handles`                                                     | Mirrors a handle's own `profile` onto its row in `me.handles`, and writes a new handle's name into it. The handle type must declare its own `profile` single with `name` and the `fields`. |
| `calls({ types })`            | `calls`, `participants` and their actions, `me.local.rings`               | Enables [call controls](#calls) in all handle types or only the types listed.                                                                                                              |
| `pulse(key)`                  | `local.pulses`, `{ heard }` by handle id, with its own fields             | Tells the service at `key` of the device's writes, and wakes a handle closed here so it syncs as another device writes in it. See [Network](network.md#bring-closed-handles-up-to-date).   |

`fields` defaults to `{ avatar: t.string }` in both. A `t.file` field is copied with its file into the handle or `handles` row it lands on, and resolves there: `sync('profile', { fields: { avatar: t.file } })`.

## @cero-base/cero/push

For the complete setup, see [Push notifications](network.md#push-notifications).
It covers the mirror, gateway, schema, UI subscription and notification worker.

- In the UI, import `firebase` from `@cero-base/cero/push/firebase` and use the generated
  client with `cero(ipc, { push: firebase(messaging()) })`.
- In the notification worker, import `push` from `@cero-base/cero/push` and export the handler
  returned by `push(spec, show)`.
- For a custom integration, choose `verify` or `receive` based on whether the store is open.

| Export                                        | What it is                                                                                                                                                                                                                                                                                   |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `push(spec, show)`                            | Verify background pushes. For new data, `show` returns `{ title, body }` or `{}` to stay silent. A missing handler gives `INVALID`. [Configure the worker](network.md#4-handle-a-notification-while-the-app-is-closed).                                                                      |
| `verify(me, payload)`                         | Verify a push in a running app. Returns `{ id, type, name, newer, ref, row }` or `null` for an unknown or invalid push.                                                                                                                                                                      |
| `receive(dir, spec, payload, { storageKey })` | What `verify` does, from the storage of an app that is not running, opened read-only. `storageKey` as `cero()` took it.                                                                                                                                                                      |
| `firebase(messaging)`                         | `@react-native-firebase/messaging` as the messaging service for the client's `push` option: pass `messaging()`. It hands over the pushes the app receives in front; the push worker answers the rest. A messaging service is any `{ subscribe(topic), unsubscribe(topic), on('push', fn) }`. |

## Schema types

```js
import { t } from '@cero-base/cero'

export const schema = {
  profile: t.single({ name: t.required(t.string), avatar: t.string }),
  todos: t.collection({ text: t.string, done: t.bool }, { indexes: { 'by-done': ['done'] } }),
  members: t.extend({ alias: t.string }),
  room: {
    profile: t.single({ name: t.string, avatar: t.string }),
    messages: t.collection({ text: t.string, image: t.file }, { own: true }),
    reactions: t.collection({ messageId: t.string, emoji: t.string }),
    react: t.action({ messageId: t.string, emoji: t.string })
  },
  local: { drafts: t.collection({ text: t.string }) }
}
```

| Declaration                  | Meaning                                                                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `t.string`, `t.bool`         | String, boolean.                                                                                                                                                                                  |
| `t.uint`, `t.int`            | Unsigned and signed integers.                                                                                                                                                                     |
| `t.bytes`                    | Bytes.                                                                                                                                                                                            |
| `t.json`                     | Any JSON value.                                                                                                                                                                                   |
| `t.fixed32`, `t.fixed64`     | Fixed-width bytes, for keys and hashes.                                                                                                                                                           |
| `t.file`                     | A file id from `cero.put(ctx.files, …)`. Reads resolve to `{ id, type, size, url }`.                                                                                                              |
| `t.required(type)`           | A required field: a row without it throws `INVALID`. Fields are optional by default.                                                                                                              |
| `t.later(x)`                 | Holds back a field, a collection, a single or an action until a later release: handles stay at the version before it. See [Schema](schema.md#hold-back-what-a-release-adds).                      |
| `t.single(fields)`           | One record, written with `set` and read without an id.                                                                                                                                            |
| `t.collection(fields, opts)` | Rows by `id`. `indexes` names field lists to query by. `own: true`: anyone who writes adds rows, only a row's author changes or deletes it, and admins and owners moderate (`REFUSED` otherwise). |
| `t.action(fields)`           | A write that stores no row: its `after` hooks are what it does.                                                                                                                                   |
| `t.extend(fields)`           | Extra fields on a builtin: `members`, `devices`, `invites`, `requests`, `handles`, `files`. Redeclaring a base field throws.                                                                      |

A plain object is a handle type: `room` above gives `me.room`. Handle types nest one level. The `local` block is device-only.

## Next

- [Errors](errors.md): every code these calls throw, and what to do.
- [Data](data.md): the operators at work.
- [Core primitives](core.md): the layer underneath.
