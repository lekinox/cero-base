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

**Protect local data.** Ask the user before switching to a different identity.
A successful switch replaces the previous local store. Keep the returned `me` and
use its current device for any later erase. Closing `me` leaves the store intact.

## cero(dir, spec, opts)

Cero stores data under `dir/main` and returns `me`. Pass a directory and the spec generated by `build`.
A missing directory argument or spec raises `REQUIRED`. A stale or unbuilt spec raises `INVALID`.

| Option           | Default                                                 | Meaning                                                                                                                                                                                                                                                                                                                                                               |
| ---------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`           | `null`                                                  | This device's name: written to its `me.devices` row on its first open, and read back as `me.device.name` for this call.                                                                                                                                                                                                                                               |
| `isMobile`       | `false`                                                 | Written with the name to this device's row on its first open.                                                                                                                                                                                                                                                                                                         |
| `phrase`         | none                                                    | The identity's BIP-39 phrase, as `cero.reveal(me)` gives it; not BIP-39 is `INVALID`. On a new `dir` it recovers that identity from another of its devices, and stores it. A set-up `dir` takes only its own: another is `INVALID`, switch with `cero.switch`.                                                                                                        |
| `invite`         | none                                                    | A device invite, as `cero.invite(me)` gives it on another device of yours. On a new `dir` this device asks in and waits, up to `pairingTimeout`, for a device of that identity to `cero.accept` it; then it is that identity, with no phrase. `TIMEOUT` keeps the request: the next `cero(dir, spec)` resumes it. `DENIED` when refused. A set-up `dir` is `INVALID`. |
| `onpairing`      | none                                                    | With `invite`: `(id) => {}`, called with the request's id as it is sent, the same id the accepting device sees in `me.requests`. Show it on both screens.                                                                                                                                                                                                             |
| `phraseWords`    | `12`                                                    | The phrase length of a fresh identity, `12` or `24`.                                                                                                                                                                                                                                                                                                                  |
| `pairingTimeout` | `30000`                                                 | How long recovery waits, in ms, to find another device of yours and be let in, `0` for as long as it takes. Past it: `TIMEOUT`.                                                                                                                                                                                                                                       |
| `maxIdleOpen`    | `16`                                                    | How many handles stay open after their last close, so a reopen gets them as they are. One more closes the least recently used. `0` closes a handle with its last close.                                                                                                                                                                                               |
| `storageKey`     | none                                                    | 32 bytes that encrypt the seed, this device's key, pending joins and the `local` scope at rest. The keys of each database stay readable in `dir`, so keep `dir` private. Keep `storageKey` in the OS keychain: Cero never stores it.                                                                                                                                  |
| `channel`        | none                                                    | Only peers on the same channel meet. `dir` keeps the first channel it is opened with: another, or none, then throws `CHANNEL_MISMATCH`.                                                                                                                                                                                                                               |
| `mirrors`        | `[]`                                                    | Mirror keys, strings or bytes. Handles, files and join replies wait on them, so devices sync without being online together.                                                                                                                                                                                                                                           |
| `relays`         | none                                                    | Blind relay keys, strings or bytes. Two devices that cannot connect direct, as on mobile carriers, connect through one; it forwards encrypted bytes and reads nothing. A connection goes through one when a direct one failed or this device is behind a randomizing NAT.                                                                                             |
| `firewall`       | none                                                    | `(remotePublicKey, payload) => boolean`: `true` refuses an incoming connection. Runs on the side that calls `cero()`: a function cannot cross RPC.                                                                                                                                                                                                                    |
| `bootstrap`      | the public DHT                                          | `[{ host, port }]` DHT nodes, for a test network.                                                                                                                                                                                                                                                                                                                     |
| `presence`       | `{ active: 8, idle: 30000, known: 8, connections: 40 }` | How many handles search and announce at once besides the ones in use, the ms one stays on after its last use, or keeps its slot, how many devices a handle keeps to dial by their keys, 0 for none, and how many connections the device keeps at once. The root always searches.                                                                                      |
| `bluetooth`      | `{}`                                                    | Bluetooth at start: `on` (`false`), `topic` (the default one, else the channel's own), `pipe` (`'l2cap'` or `'gatt'`, both peers must match), `maxOutbound`, `maxInbound`. The radio is always there; the app turns it on and off with `cero.discover`.                                                                                                               |
| `extensions`     | the spec's                                              | The extensions this instance runs, in place of the ones the spec carries. See [Extensions](#extensions).                                                                                                                                                                                                                                                              |
| `webrtc`         | a window's own                                          | Where Cero runs in the UI itself: the WebRTC calls run their media on, `require('react-native-webrtc')` on a phone. A worker has none, and joins calls without media. See [Calls](calls.md).                                                                                                                                                                          |
| `onlog`          | off                                                     | Receives [structured lifecycle and error events](errors.md#structured-logs) in process or in the worker.                                                                                                                                                                                                                                                              |
| `logs`           | `0`                                                     | Maximum number of recent events to retain in memory. Read or watch `me.logs` locally or over IPC.                                                                                                                                                                                                                                                                     |
| `onerror`        | the console                                             | Where background errors go. See [Errors](errors.md).                                                                                                                                                                                                                                                                                                                  |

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

A slow reader gets only the newest item. With `changes: true` in the query, each item also carries `changes`, the `{ prev, next }` rows that changed since the reader's last item (`prev: null` when added, `next: null` when deleted), and `reset`, `true` on the first item, whose changes list every row. A stream ends when its context closes, or with the `signal`.

## Handles

Give `open` exactly one of `{ name }`, `{ invite }` or `{ id }`. An empty ID or invite fails with `INVALID` before creating a handle.

| Call                                      | Resolves                  | Notes                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.open(ref, { name })`                | the handle                | Create one. Pass `{ name: null }` for an unnamed handle.                                                                                                                                                                                                                                                                                                                                      |
| `cero.open(ref, { id })`                  | the handle                | Open one in your list. `UNKNOWN` when it is not there.                                                                                                                                                                                                                                                                                                                                        |
| `cero.open(ref, { invite })`              | the handle                | Join. [Below](#join).                                                                                                                                                                                                                                                                                                                                                                         |
| `cero.invite(room, opts)`                 | a string or `null`        | Create an invite. With `{ to, from }` Cero delivers it through a shared handle. Repeating a delivered invite for the same role, including during admission or after joining, returns `null`. [Directed invites](handles.md#invite-someone-you-know) covers retry and permission errors. On `me` this creates a [device invite](#devices).                                                     |
| `cero.revoke(room, invite)`               | `true` if it was live     | Takes the string `cero.invite` returned, or the `id` of its `room.invites` row. Its waiting requests are turned away. Needs remove: `DENIED`.                                                                                                                                                                                                                                                 |
| `cero.accept(room, request, { role })`    | `undefined`               | Let in a `room.requests` row. `role` is the invite's by default: above it `INVALID`, above your own `REFUSED`. `EXPIRED` past the invite's `ttl`. On `me`: link it.                                                                                                                                                                                                                           |
| `cero.decline(room, request, { reason })` | `undefined`               | Turn it away: the joiner's `open` rejects with `DENIED` and your `reason` as `err.reason`.                                                                                                                                                                                                                                                                                                    |
| `cero.rotate(room)`                       | `{ epoch }`               | Rotate the key: a member removed before it reads nothing written after. A removal by an admin or the owner rotates it as it resolves; this is for any other time. Needs remove: `REFUSED`.                                                                                                                                                                                                    |
| `cero.leave(room)`                        | `undefined`               | Remove yourself from its members, drop it from your list on every device and close it here. `INVALID` for the last owner of a handle others are in.                                                                                                                                                                                                                                           |
| `cero.close(ctx)`                         | `undefined`               | Close a handle, or `me` and everything under it. The data stays.                                                                                                                                                                                                                                                                                                                              |
| `cero.cancel(me, invite)`                 | `true` if it ended a join | Give up a join for good, from any device and with any invite to its room: its row reads `cancelled` until a launch of the device that asked after the room holds the cancel, 2 days at most, its waiting `open` rejects with `CANCELLED`, and its request leaves `requests` once that device is online. A join a member let in ends too, while its row reads `joining`: the row keeps no key. |

`accept` and `decline` need the invite permission (`REFUSED`) and throw `UNKNOWN` for a request already settled or not seen yet.

### Join

`cero.open(me.room, { invite })` resolves the handle once a member's device lets you in and hands over its keys. A handle already in your list resolves at once.

- After 30 s `open` rejects with `TIMEOUT`. The join continues across restarts. Watch `me.room` with `{ status: cero.STATUS.ASKING }`. Opening the same invite waits on that join. A newer invite replaces it. `cero.cancel(me, invite)` ends the attempt on all devices.
- The row moves from `ASKING` to `JOINING` when the keys arrive, then to `IN` when this device joins. A launch cancels incomplete joins after two days. `DENIED` includes a `reason`. `DENIED`, `EXPIRED` and `REMOVED` stay visible for two days. `CANCELLED` can clear sooner once the cancellation reaches the room. A completed leave clears the row.
- It rejects with `DENIED`, their reason in `err.reason`, when a member turned you away, `EXPIRED` when the invite is past its `ttl`, `INVALID_INVITE` when the string is not an invite, and `NETWORK_ERROR` when the join could not be sent: `open` again.
- The handle turns a join away by itself, `DENIED` once a member who can invite is online, with `err.reason` `'revoked'`, `'spent'` (a single-use invite already used), `'removed'` (an invite minted before your removal, or spent by one) or `'denied'` (an invite made `to` someone else). Either way the join ends, and its row says how.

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

Set a role with `cero.set(room.members, { id, role })`: you need to be an admin or owner, outrank the member's current role, and not grant above your own (`REFUSED` otherwise). Remove a member with `cero.del(room.members, id)`: admin or owner, and outrank them. Anyone may remove themselves, except the last owner of a handle others are in (`INVALID`). `cero.del(room.devices, id)` removes a device the same way. A member set to reader stops writing at once, and writes again once set back.

## App and device

| Call                                      | Resolves    | Notes                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.suspend(me)`                        | `undefined` | The app goes to the background: a write no peer has taken yet is given 2 s to reach a connected one, then network, storage and radio pause, and every `status.suspended` reads `true`. `INVALID` on a handle.                                                                                                         |
| `cero.resume(me)`                         | `undefined` | The app is back. `INVALID` on a handle.                                                                                                                                                                                                                                                                               |
| `cero.activate(room)`                     | `undefined` | The handle is in use: it ranks first on the swarm, searching and announcing.                                                                                                                                                                                                                                          |
| `cero.activate(room, false)`              | `undefined` | Rank the handle last: on the swarm only while a slot is spare, until something lands in it.                                                                                                                                                                                                                           |
| `cero.reveal(me)`                         | the phrase  | The recovery phrase, 12 or 24 words.                                                                                                                                                                                                                                                                                  |
| `cero.discover(me, on = true, { topic })` | `undefined` | The radio on (`true`) or off (`false`), on `topic` or else the default topic: the one `cero()` started with, or the channel's own. Anything else is `INVALID`. On, it links with the devices in range on the same channel and topic, and joins and sync run over those links as over the internet. Nothing is stored. |

## Calls

With the `calls()` extension in the build, every handle type has calls, or the `types` it names. [Calls](calls.md) walks through them.

```js
// room from cero.open, in a build with calls(); ana is a row of room.members
const line = await cero.calls.dial(room, { to: [ana.id] })
const { data: current } = await cero.get(line.call)
const { data: ongoing } = await cero.get(room.calls, { endedAt: 0 })
for await (const { data } of cero.watch(line.peers, { status: cero.STATUS.CONNECTED })) render(data)
await cero.calls.leave(line)
```

| Call                                                                  | Resolves     | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.calls.dial(room, { to, stream })`                               | a line       | Join the call going, where another device is heard on this device's clock, or start one, ringing the members `to` names by id, every other member who writes without it; with a call going, `to` rings those too. The same room gives the same line until it closes. `stream`, a `MediaStream` of the camera and microphone, goes to the others where WebRTC runs. `INVALID` without `calls()` on the handle's type, with a `to` that is not ids or a `stream` that is no `MediaStream`, `UNKNOWN` for a `to` that is no member, `NOT_WRITABLE` for a reader. A join that lands after the call ended is refused: `REFUSED` reaches `onerror` and the line closes. |
| `cero.watch(line.call)`                                               | a `Readable` | The current call row, or `null` when this device has no seat. `cero.get(line.call)` reads it once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `cero.watch(line.peers, query)`                                       | a `Readable` | Other devices as `{ id, memberId, stream, screen, audio, video, sharing, status, level }`. Filter with `{ status: cero.STATUS.CONNECTED }`. Media stays in the UI. A worker sees null streams and the transport connection status.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `cero.calls.mute(lane)`, `cero.calls.mute(lane, false)`               | `undefined`  | `lane` is `line.audio` or `line.video`; anything else is `INVALID`. The track goes off, or back on, on this device at once, and every device on the call sees the flag.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `cero.calls.share(line, stream)`                                      | `undefined`  | Send `stream` as the camera and microphone, in place of the ones before, with the mutes kept. In a worker with no UI it does nothing. Not a line or `line.screen`, or no `MediaStream`: `INVALID`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `cero.calls.share(line.screen, stream)`                               | `undefined`  | Send `stream` as a screen beside the camera: the others get it as `screen`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `cero.calls.share(line, null)`, `cero.calls.share(line.screen, null)` | `undefined`  | Stop sending the camera and microphone, or the screen; the call goes on and the app's tracks stay as they are.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `cero.calls.leave(line)`                                              | `undefined`  | This device leaves; the call ends once no device is left on it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `cero.calls.end(line)`                                                | `undefined`  | Ends the call for everyone on it. Not a line: `INVALID`. Two at once end it once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `cero.calls.decline(room, ring, { reason })`                          | `undefined`  | Turn down the call a row of `me.local.rings` rings for: your devices stop ringing, the call shows your `reason` in its `denied`, and it ends once every member it rang turned it down before anyone answered.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `cero.watch(me.local.rings)`                                          | a `Readable` | Incoming rings as `{ id, type, name, rungBy, rungAt, expiresAt }`. The id identifies the room. A ring expires after 45 seconds locally. Rings first seen after two minutes are skipped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `cero.watch(me.local.lines)`                                          | a `Readable` | Rooms this device has joined on a call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

A line has `audio`, `video`, `screen`, `call` and `peers` refs, an `id`, and a `signal` that fires as it closes, after a local `leave`, an `end`, or the last device leaving; its connections close with it. `cero.calls.end`, `cero.calls.mute`, and `cero.calls.share` on a closed line are `CLOSED`. `calls()` declares, in each type it reaches, `calls`, `participants`, the actions `callStart`, `callJoin`, `callLeave`, `callEnd`, `callDeny`, `callBeat` and `callLane`, and `me.local.rings` and `me.local.lines`; a write to the two collections from the app is `REFUSED`.

## Mail

Both `send` and `receive` accept `me` or an open room as the first argument. Rooms use
the same device mailbox and signing identity as `me`. Only the worker can register a receiver.

Messages to an address, between any two devices, members of nothing in common. An address is a string to share; only whoever holds its secret receives what is sent to it.

```js
// the receiver, where cero runs: a secret of its own, and the address it shares
const secret = crypto.randomBytes(32)
const address = cero.derive(secret)
const stop = cero.receive(me, secret, async (data, { id, from, device }) => {
  // id: this message's, from: the sender's identity id, device: its device id, both verified
})

// the sender, given the address
await cero.send(me, address, { text: 'hi' })
```

| Call                                             | Resolves        | Notes                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------ | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.derive(secret)`                            | the address     | Synchronous. One secret, one address.                                                                                                                                                                                                                                                                                                                                                                                         |
| `cero.send(me, address, data, { keep })`         | `undefined`     | Any value, signed by this identity for that address. Resolves once the outbox keeps it; it is delivered in the background, sent again after a restart until a device or a mirror stored it, and waits on a mirror for an owner who is offline: a mirror hands over the newest 32 waiting for one address, so older ones beyond that are not delivered through it. Not an address: `INVALID`.                                  |
| `cero.receive(me, secret, fn, { keep, signal })` | a stop function | `fn(data, { id, from, device })` for each message. A message stays until `fn` resolves; one it did not finish comes again on the next start, so one may arrive twice, never not at all, under the same `id`. One it finished does not come again for 30 days; one a mirror still announces after that comes again. Anything unsigned, tampered or signed for another address is dropped. The worker's: `INVALID` on a client. |

- **Kept by default.** Each message travels in a core of its own, kept on both ends. `keep: false` on `send` erases the sender's copy once a device or a mirror stored it; on `receive`, it erases each message from this device once `fn` resolved. A message that was being read when the app was killed or its inbox stopped is read again on the next start, handed over or dropped as any other, and stays on the device whatever `keep` says. A mirror keeps its copy either way. Neither device's local store holds the value: the sender's keeps it sealed for the address, the receiver's keeps none.
- **One address, many devices.** Every device holding the secret receives. With `keep: false` on the sender, a device that comes late may find the message already erased: let the first one that handles it write what the others need into a handle they share.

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

| Call                                     | Resolves             | Notes                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.invite(me)`                        | the invite, a string | For one device, confirmed by hand, two hours by default: `{ ttl }` sets it. It carries your identity's public key, which the new device checks its link against.                                                                                                                                                                                     |
| `cero.accept(me, request)`               | `undefined`          | Link the device of a `me.requests` row: this device attests its key, and every device of yours replies with the root's keys. `UNKNOWN` for a request already settled.                                                                                                                                                                                |
| `cero.decline(me, request, { reason })`  | `undefined`          | Turn it away: its `cero()` rejects with `DENIED`.                                                                                                                                                                                                                                                                                                    |
| `cero.switch(me, { invite, onpairing })` | the new `me`         | The same link from an app already open: see [Switch to another identity](identity.md#switch-to-another-identity).                                                                                                                                                                                                                                    |
| `cero.reveal(me)`                        | the phrase           | On the device that created the identity, or recovered it with the phrase. A linked device has none: `INVALID`.                                                                                                                                                                                                                                       |
| `cero.set(me.devices, { id, name })`     | `{ data }`           | Name a device: each of your devices names itself and any other of yours that is not removed. Only `name` changes on another's row; a device of someone else is `REFUSED`.                                                                                                                                                                            |
| `cero.erase(me.device)`                  | `undefined`          | Remove this device and erase its local store. The last device is protected.                                                                                                                                                                                                                                                                          |
| `cero.del(me.devices, id)`               | `undefined`          | Remove a device: it loses its seat in your root and in every handle. The root, and each handle open on this device where it sat, rotate their keys before this resolves, so what you write next is not its to read. Its key never comes back, not by a claim, a join or a link. It returns only as a new device: a wipe, then a phrase or an invite. |

## Recovery

```js
// spec from build(); phrase: typed on the first-run screen, or null for a new identity
const known = await cero.peek('./data', spec) // before cero() opens the dir
const me = await cero('./data', spec, { phrase: known ? null : phrase })
```

| Call                                     | Resolves                                                                                                                                                          | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.switch(me, { phrase })`            | the new `me`                                                                                                                                                      | The same identity: `me`, unchanged. Otherwise it opens the phrase's identity beside `me`, with the other options, and recovers it from a device of that identity; once it has opened, it closes `me`, deletes its data (every handle, key and local row on this device) and resolves with the new one. None reachable within `pairingTimeout`: `TIMEOUT`, and `me` is as it was. `me` closed while it waits: `CLOSED`, its data kept. `REQUIRED` without a phrase, `INVALID` for one that is not BIP-39. The same call on a client. |
| `cero.switch(me, { invite, onpairing })` | the new `me`                                                                                                                                                      | Links beside `me`, as `cero()` with `invite` does, and once accepted replaces `me` and its data: this device becomes one of the identity behind it, with no phrase on it. `INVALID_INVITE`, `DENIED`, `TIMEOUT` or a newer `restore`/`link` (`CLOSED`) leave `me` as it was; `me` closed while it waits is `CLOSED` too, its data kept. `onpairing` gets the request's id as it is sent. It waits for the accept as long as the invite lasts, then up to `pairingTimeout` for its seat. A client makes the same call.               |
| `cero.peek(dir, spec, { storageKey })`   | `'ready'` when `dir` holds an identity, `'recovering'` or `'linking'` while a recovery or a link waits for a device of its identity, `null` when it holds nothing | For a launcher choosing between a first-run screen, a waiting one and a normal boot: `cero(dir, spec)` goes on with a waiting recovery or link. Call it before `cero()` opens `dir`. `storageKey` as `cero()` takes it.                                                                                                                                                                                                                                                                                                             |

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

Run `build(specDir, schema, { ns, extensions })` after each schema change. It writes
`index.js` with named exports `spec` and `meta`. The `ns` prefix for schema IDs defaults
to `'cero'`.

A build fails with `INVALID` if you reuse a [reserved name](schema.md#reserved-names),
apply `t.extend` to a custom ref or redeclare a built-in field.

### Generated entry points

| Module             | Use                                                                     |
| ------------------ | ----------------------------------------------------------------------- |
| `./spec/index.js`  | Import `spec` for `cero(dir, spec, opts)` in process.                   |
| `./spec/worker.js` | Import `serve` and call `serve(ipc, { storage, onlog })`.               |
| `./spec/client.js` | Import `cero` and call `cero.peek(ipc)` or `cero(ipc, opts)` in the UI. |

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

Use this entry point in an extension bundled with a spec. It exports `cero`, `t`, `bundled` (the two default sync extensions), `extensionsOf(spec, list)` and the factories below. The named `calls` export creates the extension. Use `cero.calls` for call controls.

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

| Export                                        | What it is                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `push(spec, show)`                            | The bare-kit push worker, a module's default export: verifies each push the OS hands it and, for one about new data, answers with what the show handler returns, the notification `{ title, body }`, or `{}` for none. The push carries `payload`; the app's notification extension adds `storage`, the directory `cero()` opened, and `storageKey` when the store is encrypted. Without a handler it throws `INVALID`. |
| `verify(me, payload)`                         | Verify a push in a running app. Returns `{ id, type, name, newer, ref, row }` or `null` for an unknown or invalid push.                                                                                                                                                                                                                                                                                                 |
| `receive(dir, spec, payload, { storageKey })` | What `verify` does, from the storage of an app that is not running, opened read-only. `storageKey` as `cero()` took it.                                                                                                                                                                                                                                                                                                 |
| `firebase(messaging)`                         | `@react-native-firebase/messaging` as the messaging service for the client's `push` option: pass `messaging()`. It hands over the pushes the app receives in front; the push worker answers the rest. A messaging service is any `{ subscribe(topic), unsubscribe(topic), on('push', fn) }`.                                                                                                                            |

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
