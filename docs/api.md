# API reference

[Docs](README.md) · Previous: [How it works](how-it-works.md) · Next: [Errors](errors.md)

[Startup options](#cerodir-spec-opts) · [Built-in refs](#builtin-refs) · [Row status](#row-status) · [Worker and UI](#generated-entry-points) · [Push](#cero-baseceropush) · [Errors](errors.md)

Every verb takes a **ref** first: a pointer to a collection (rows with ids), a single (one
record), an action, or a type of **handle**, a space you share with others, such as a room.
Below, `me.room` is your list of rooms and `room.messages` holds the messages in one room.

```js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js' // written by build(), see Schema

const me = await cero('./data', spec, { name: 'laptop' })
const room = await cero.open(me.room, { name: 'general' })
await cero.put(room.messages, { text: 'hi' })
const { data } = await cero.get(room.messages, { limit: 20 })
```

`get`, `put` and `set` resolve to `{ data }`, and a list read to
`{ data, size, limit, offset, total }`. See [Data](#data).

## The package

Import `{ cero, t }` from `@cero-base/cero`. Start with `cero(dir, spec, opts)`, then call the
verbs on `cero`, such as `cero.get` and `cero.set`. Each verb is also a named export.

Three sets of constants come too, as named exports and on `cero`, so `cero.STATUS` also works in
the worker and UI:

- `STATUS`: numbers for row and connection states ([Row status](#row-status)).
- `SETUP`: what `cero.peek` finds in an existing store ([Recovery](#recovery)).
- `LOGS`: the four event levels ([structured logs](errors.md#structured-logs)).

| Task                                            | Verbs on `cero`                                                                       |
| ----------------------------------------------- | ------------------------------------------------------------------------------------- |
| [Data](#data)                                   | `get`, `set`, `put`, `del`, `watch`, `download`                                       |
| [Sharing](#handles)                             | `open`, `close`, `invite`, `accept`, `decline`, `revoke`, `cancel`, `leave`, `rotate` |
| [Identity](#devices)                            | `peek`, `reveal`, `switch`, `erase`                                                   |
| Actions and [hooks](#hooks)                     | `call`, `hook`, [`tx`](#tx), `supports`                                               |
| [Networking and app lifecycle](#app-and-device) | `activate`, `discover`, `suspend`, `resume`                                           |
| [Mail](#mail)                                   | `derive`, `send`, `receive`                                                           |

The optional [calls extension](calls.md) adds `cero.calls.dial`, `mute`, `share`, `decline`,
`leave` and `end`. The [runnable example](https://github.com/lekinox/cero-base/blob/main/packages/cero/example/verbs.js)
uses all 29 verbs and all six call controls on a private test network.

## cero(dir, spec, opts)

`cero(dir, spec, opts)` opens your identity on this device and resolves to `me`, the root
context. On first use it creates, recovers or links an identity.

`dir` is the data directory: Cero keeps its data under `dir/main`. `spec` is the code
[`build`](#cero-basecerobuild) generates from your schema. A missing `dir` or `spec` throws
`REQUIRED`. An old or unbuilt spec throws `INVALID`.

Most apps keep the defaults. In a worker app, give these options to
[`serve`](#cero-baseceroserver), and pass `phrase`, `invite` and `onpairing` to the UI client.

```js
const me = await cero(dir, spec, {
  identity: { words: 24 },
  pairing: { timeout: 0 },
  handles: { idle: 4 }
})
```

### Identity and storage

| Option            | Default | Meaning                                            |
| ----------------- | ------- | -------------------------------------------------- |
| `name`            | `null`  | This device's name, saved on first open.           |
| `isMobile`        | `false` | Marks this device as mobile on first open.         |
| `identity.words`  | `12`    | A new recovery phrase has 12 or 24 words.          |
| `phrase`          | none    | Recovers an identity from its BIP-39 phrase.       |
| `invite`          | none    | Links a fresh store with a device invite.          |
| `onpairing`       | none    | Receives the request id to show on both devices.   |
| `pairing.timeout` | `30000` | Milliseconds per pairing step. `0` waits forever.  |
| `handles.idle`    | `16`    | Unused handles kept open. `0` keeps none.          |
| `storageKey`      | none    | A 32-byte key that encrypts local secrets on disk. |

- An existing store keeps its phrase length and accepts only its own `phrase`. Use
  [`cero.switch`](#switch-an-open-app) to change identities.
- With `invite`, another of your devices must accept the request. A timeout leaves it pending
  for the next open. Linking from a UI client always waits for the answer.
- Past `handles.idle`, the least recently used handle closes first.
- `storageKey` encrypts the seed, the device key, pending joins and local data. Keep it in the
  OS keychain. The keys that open your data stay readable either way, so keep the directory private.

See [Your devices](identity.md) for recovery, approval and timeouts.

### Connections

| Option                 | Default        | Meaning                                              |
| ---------------------- | -------------- | ---------------------------------------------------- |
| `bootstrap`            | public network | Discovery nodes, as `[{ host, port }]`.              |
| `channel`              | none           | Only peers on the same channel connect.              |
| `mirrors`              | `[]`           | Mirror keys, as strings or bytes.                    |
| `relays`               | none           | Relay keys, as strings or bytes.                     |
| `firewall`             | none           | `(remotePublicKey, payload) => boolean`              |
| `presence.active`      | `8`            | Extra handles that look for peers in the background. |
| `presence.idle`        | `30000`        | Milliseconds a recently used handle keeps its slot.  |
| `presence.known`       | `8`            | Devices remembered per handle for direct dialing.    |
| `presence.connections` | `40`           | The most connections this device keeps.              |
| `bluetooth`            | `{}`           | `on`, `topic`, `pipe`, `maxOutbound`, `maxInbound`.  |

- Use a private `bootstrap` network in tests. Passing `undefined` keeps the default.
- Changing `channel` for an existing store throws `CHANNEL_MISMATCH`.
- A **mirror** keeps your encrypted data, so devices online at different times still sync. A
  **relay** forwards encrypted traffic between peers that cannot connect directly. See
  [Network](network.md).
- `firewall` returns `true` to refuse an incoming connection. It runs where Cero opens the store.
- The root always looks for peers. `presence.known: 0` turns direct dialing off.
- Bluetooth discovery starts off. Peers must use the same `pipe`, `'l2cap'` or `'gatt'`.

### App behavior

| Option       | Default          | Meaning                                                      |
| ------------ | ---------------- | ------------------------------------------------------------ |
| `extensions` | from the spec    | The inline [extension](#extensions) list given to `build`.   |
| `operators`  | from the spec    | The inline [operator](operators.md) map given to `build`.    |
| `webrtc`     | the window's     | WebRTC bindings where media runs. See [Calls](calls.md).     |
| `onlog`      | off              | Receives [structured events](errors.md#structured-logs).     |
| `logs`       | `0`              | How many recent events `me.logs` keeps in memory.            |
| `onerror`    | redacted console | Receives private background errors. See [Errors](errors.md). |

A module path in the build loads extensions and operators on its own. In a worker app, pass
`webrtc` to the UI client. `onlog` runs in process or in the worker, and `me.logs` can be read or
watched locally or over IPC.

## Contexts

A **context** is either `me`, your identity on this device (the root), or an open handle.

| Member        | On     | Holds                                                  |
| ------------- | ------ | ------------------------------------------------------ |
| `id`          | both   | A z32 string: your identity id, or the handle's id.    |
| `device`      | root   | `{ id, name }` for this device.                        |
| `type`        | handle | The handle type, such as `'room'`.                     |
| your refs     | both   | One ref per schema entry: `me.todos`, `room.messages`. |
| builtin refs  | both   | [Below](#builtin-refs).                                |
| `local.<ref>` | root   | The schema's `local` block, kept on this device only.  |

- `me.device.id` is this device's id in `me.devices`. `me.device.name` is the `name` option of
  this `cero()` call. The stored name is in `me.devices`.
- A handle ref such as `me.room` lists your handles of that type. `{ status }` filters the list,
  and an id reads one entry at any status.
- `local` refs take `put`, `set`, `get`, `del` and `watch`, but no hooks, actions or `tx`.

A ref is `{ ctx, name, kind, type }`. `kind` is `'collection'`, `'single'`, `'action'` or
`'handle'`, or `'lane'` on a call [line](#calls). A **type ref** such as `me.room.messages` names
that ref in every handle of the type and carries `type: 'room'`. Hooks take type refs; reads and
writes take a handle's own refs.

### For extensions

An extension's `setup(me)` can also read these, in process only.

| Member     | On     | Holds                                                |
| ---------- | ------ | ---------------------------------------------------- |
| `identity` | both   | The Core `Identity`: `id`, `publicKey`, `sign`.      |
| `signal`   | both   | An `AbortSignal` that fires when the context closes. |
| `name`     | handle | The name this device created the handle with.        |

`sync('handles')` keeps `name` in step with the handle's `profile`.

## Builtin refs

Every context has these refs without declaring them. [`t.extend`](#schema-types) adds fields to
the first six. The last four are read-only.

| Ref        | On    | Row fields                                                                                                       |
| ---------- | ----- | ---------------------------------------------------------------------------------------------------------------- |
| `members`  | every | `{ id, role, name, key, createdAt, updatedAt, index }`                                                           |
| `devices`  | every | `{ id, memberId, name, isMobile, createdAt, updatedAt, index }`                                                  |
| `invites`  | every | `{ id, role, expiresAt, reuse, confirm, to, createdAt, index }`                                                  |
| `requests` | every | `{ id, identity, key, invite, role, status, expiresAt, reply, createdAt, index }`                                |
| `handles`  | every | `{ id, type, key, encryptionKey, name, createdAt, updatedAt, index, status, reason, removedBy, invite, writer }` |
| `files`    | every | `{ id, name, memberId, type, size, url, index, createdAt, updatedAt }`                                           |
| `status`   | every | One row, [below](#status).                                                                                       |
| `nearby`   | root  | `{ id, device, name, isMobile, handles }`                                                                        |
| `topics`   | root  | `{ id, handle, type, name }`                                                                                     |
| `logs`     | root  | `{ id, createdAt, level, event, code }`                                                                          |

- **`members`**: `id` is the member's identity id. In `devices`, `memberId` names the device's member.
- **`invites`**: `id` is the invite's public id in hex. An `expiresAt` of `0` means never. A
  directed invite names its recipient in `to`.
- **`requests`**: joins waiting for an answer. `identity` and `key` are the joiner's identity and
  device keys, and `invite` is the invite id in hex. `{ status: cero.STATUS.ASKING }` lists those
  still waiting.
- **`handles`**: a list returns only status `cero.STATUS.IN` unless you filter by `status`. A
  read by id returns any status. `writer` is the `id` of your pending join in that handle's `requests`.
- **`files`**: `memberId` is the uploader, and [declared fields](data.md#file-metadata) appear
  too. `url` is served by this device. A copy records its source in `from`.
- **`nearby`**: one row per device linked over Bluetooth. `id` is the person's identity, so your
  other devices carry yours. `device` stays the same for that device. `name` comes
  from their `profile`, else from a handle you share and have open here, else `null`. `handles` lists
  the handles that device [shows nearby](network.md#show-a-handle-to-nearby-devices), each
  `{ id, type, name, invite }`.
- **`topics`**: one row per handle. `id` is the push topic a device subscribes to.
- **`logs`**: [recent events](errors.md#structured-logs), `code` optional. Saving them elsewhere
  is up to your app.

Cero reserves `status` on every context and `nearby`, `topics` and `logs` on the root.

A shared app collection adds `id`, `index`, `createdAt`, `createdBy`, `updatedAt` and
`updatedBy`. `put` and `set` keep the original id, position, creation time and creator. The latest
authenticated write sets the update time and editor. Times are milliseconds since the Unix epoch.
Local app collections leave out `createdBy` and `updatedBy`.

### Row status

`cero.STATUS` gives a number to each stage a row can be in.
Compare with `===`, since `CONNECTING` is `0`. A row's `status` field holds one of these numbers.
A context's `status` ref is different: one row about this device, [below](#status).

| Rows                              | Constants in `cero.STATUS`                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `line.peers`                      | `CONNECTING` 0, `CONNECTED` 1, `RECONNECTING` 2                                                                    |
| `room.calls`                      | `RINGING` 3, `ANSWERED` 4, `ENDED` 5, `MISSED` 6                                                                   |
| `room.requests` and `me.requests` | `ASKING` 7, `ADMITTED` 8                                                                                           |
| `members` by id                   | `IN` 10, `LEFT` 12, `REMOVED` 13                                                                                   |
| `me.handles` and handle types     | `ASKING` 7, `JOINING` 9, `IN` 10, `LEAVING` 11, `LEFT` 12, `REMOVED` 13, `DENIED` 14, `EXPIRED` 15, `CANCELLED` 16 |
| `nearby` in `me.status`           | `OFF` 17, `ON` 18, `WAITING` 19, `STARTING` 20, `UNAUTHORIZED` 21, `UNSUPPORTED` 22                                |

To [check membership](handles.md#check-membership), read the member by id and test
`member?.status === cero.STATUS.IN`. Someone who left or was removed reads as
`{ id, status, removedBy }`, and an unknown id as `null` in `data`. Cero computes this status on
reads and watches by id. Lists hold current members only.

Your own rows get a status only if you declare `status: t.uint`, with numbers you choose.

### status

This read-only row describes this device in a context. Read it with `cero.get(room.status)`.

| Field       | Value                                                             |
| ----------- | ----------------------------------------------------------------- |
| `role`      | Your role here, or `null` when you are not a member.              |
| `writable`  | `true` once this device has been let in and can write here.       |
| `epoch`     | The number of the key in use, `0` before the first rotation.      |
| `suspended` | `true` between `cero.suspend(me)` and `cero.resume(me)`.          |
| `behind`    | `0`, or the newer app version this context is at.                 |
| `version`   | The app version this context is at.                               |
| `nearby`    | The [Bluetooth radio status](network.md), a `cero.STATUS` number. |
| `topic`     | On a handle, the push topic a device subscribes to.               |
| `owed`      | `true` while this device waits for keys from your other devices.  |

- While `behind` is above `0`, this device reads, but its writes throw `BEHIND` until you update the app.
- `cero.supports` checks `version`. An owner's or an admin's device on a newer app moves it forward.
- While `owed`, the device works with the keys it has and reads the rest once they arrive.
- List nearby devices through `me.nearby`.

## Data

| Call                                        | Resolves                               | Notes                                              |
| ------------------------------------------- | -------------------------------------- | -------------------------------------------------- |
| `cero.put(ref, row)`                        | `{ data }`                             | Adds a row, or replaces the row with that `id`.    |
| `cero.put(ctx.files, { data, type, name })` | `{ data }` with the full file row      | Uploads bytes.                                     |
| `cero.set(ref, row, { upsert })`            | `{ data }`                             | Merges the fields you pass into the row.           |
| `cero.set(ctx.files, { id, ...fields })`    | `{ data }`                             | Edits a file's name or declared fields.            |
| `cero.download(ctx.files, file)`            | `{ data }` with the full file row      | Brings all of a file's bytes to this device.       |
| `cero.get(ref)` on a single                 | `{ data }`, the row or `null`          |                                                    |
| `cero.get(ref, id)`                         | `{ data }`, the row or `null`          |                                                    |
| `cero.get(ref, query)`                      | `{ data, size, limit, offset, total }` | Lists rows.                                        |
| `cero.del(ref, id)`                         | `undefined`                            | Deletes by id. `cero.del(ref)` clears a single.    |
| `cero.watch(ref, query, { signal })`        | a `Readable`                           | [Below](#watch).                                   |
| `cero.call(ref, data)`                      | `undefined`                            | Runs an action.                                    |
| `cero.supports(ref, field)`                 | `true` or `false`                      | Whether the handle has turned on a held-back part. |

- **`put`** clears optional fields you leave out. Use `set` for a single.
- **`put` on `files`**: `data` is the bytes, `type` the MIME type, plus any fields declared with
  `files: t.extend(...)`.
- **`set`** inserts a row for a new id. With `upsert: false`, a missing row gives
  `{ data: null }`. A `t.file` field takes a file id, the file object you read, or `null` to clear it.
- **`set` on `files`** keeps the bytes and the uploader. A missing file gives `{ data: null }`.
- **`download`** takes the file or its id. It resolves once every part of the file is on this
  device, at once if it already is. When no reachable device gives the next part within 30 seconds
  it throws `TIMEOUT`; call it again to carry on. Closing the handle ends one that waits, with
  `CLOSED`. A file not in that `files` throws `UNKNOWN`.
- **On a handle ref**, `get(me.room, id)` reads that handle's entry in your list, and
  `del(me.room, id)` dismisses an ended one.
- **A list**: `size` counts the rows returned. `limit` defaults to `null` and `offset` to `0`.
  `total` counts all matches, or is `null` when Cero skipped the count. `total: true` forces it.
- **`call`** runs the action's `after` [hooks](#hooks). With none on this device, it throws `INVALID`.
- **`supports`** checks a collection, single or action held back with
  [`t.later`](schema.md#hold-back-what-a-release-adds), or one of its fields. Writing one the
  handle has not turned on throws `UNSUPPORTED`. `ref` is on `me` or an open handle. A `field`
  the ref lacks throws `UNKNOWN`.

A write with a field the schema does not declare, or without a `t.required` field, throws
`INVALID` naming the field. Lists come back in this order:

- When equality filters match an index: by the index fields, then `id`.
- With a range (`gt`, `gte`, `lt`, `lte`): by `id`, reading only the page.
- Otherwise in the order rows were added. `me.local` lists by `id`.

| Query key                | Meaning                                         |
| ------------------------ | ----------------------------------------------- |
| any declared field       | Equality, as in `{ done: false }`.              |
| `status`                 | One code, or an array of codes.                 |
| `gt`, `gte`, `lt`, `lte` | Bounds on `id`.                                 |
| `limit`                  | At most this many rows.                         |
| `offset`                 | Skip this many matches before applying `limit`. |
| `reverse`                | Last first.                                     |
| `search`                 | Every word must appear in some string field.    |
| `fields`                 | Restrict `search` to these fields.              |
| `total`                  | `true` counts every match even past `limit`.    |

- A filter on a field the ref does not declare throws `INVALID`.
- `limit`, `offset` and status codes take nonnegative safe integers. Omit unused options or pass
  `undefined`.
- `search` ignores case and accents. By default it skips `id`, `memberId`, `createdBy` and
  `updatedBy`.
- An empty `status` array matches nothing. `{ status: 4 }`, `{ status: [4] }` and
  `{ status: [4, 4] }` use the same index when there is one, and return the same pages, order and
  totals. With several codes, Cero filters before `offset` and `limit`, and their order does not
  change the row order.

### watch

`cero.watch(ref, query, { signal })` returns a readable stream. Each item is what `get` would
return at that moment, so `query` may also be an id.

```js
// me from cero(); render and patch are your UI's
const todos = cero.watch(me.todos, { done: false, changes: true })
for await (const { data, changes, reset } of todos) {
  if (reset) render(data)
  else patch(changes)
}
```

A slow reader skips to the latest result. With `changes: true`, the first item has `reset`, and
each later item's `changes` lists every row changed since the item before. Each change is
`{ prev, next }`: `prev` is `null` for a new row and `next` is `null` for a removed one.

To [stop watching](data.md#follow-changes), call `todos.destroy()`, abort the signal or close
the context.

## Handles

Open a handle with exactly one of `{ name }`, `{ invite }` or `{ id }`. An empty id or invite
throws `INVALID` before anything is created.

| Call                                      | Resolves              | Notes                                                  |
| ----------------------------------------- | --------------------- | ------------------------------------------------------ |
| `cero.open(ref, { name })`                | the handle            | Creates one. `{ name: null }` leaves it unnamed.       |
| `cero.open(ref, { id })`                  | the handle            | Opens one in your list, or throws `UNKNOWN`.           |
| `cero.open(ref, { invite })`              | the handle            | Joins. [Below](#join).                                 |
| `cero.invite(room, opts)`                 | a string or `null`    | Creates an [invite](#invite-options).                  |
| `cero.revoke(room, invite)`               | `true` if it was live | Cancels an invite. Needs remove (`DENIED`).            |
| `cero.accept(room, request, { role })`    | `undefined`           | Lets in a `room.requests` row.                         |
| `cero.decline(room, request, { reason })` | `undefined`           | Turns a request away.                                  |
| `cero.rotate(room)`                       | `{ epoch }`           | Gives the handle a new key. Needs remove (`REFUSED`).  |
| `cero.leave(room)`                        | `undefined`           | Leaves the handle for good.                            |
| `cero.close(ctx)`                         | `undefined`           | Closes a handle, or `me` and all under it. Data stays. |
| `cero.cancel(me, invite)`                 | `true` if cancelled   | Gives up a join that is still waiting.                 |

- **`invite`** on `me` creates a [device invite](#devices). With `{ to, from }`, Cero delivers
  it through a handle you share. Repeating a delivered invite for the same role returns `null`,
  even during or after the join. [Directed invites](handles.md#invite-someone-you-know) covers
  retries and permission errors.
- **`revoke`** takes the string `cero.invite` returned, or the `id` of its `room.invites` row,
  and turns away the requests waiting on it.
- **`accept`** grants the invite's role unless you pass `role`: above it `INVALID`, above your
  own `REFUSED`. Past the invite's `ttl` it throws `EXPIRED`. On `me`, it links a device.
- **`decline`** makes the joiner's `open` reject with `DENIED`, with your `reason` as `err.reason`.
- `accept` and `decline` need the invite permission (`REFUSED`). An unknown or settled request
  throws `UNKNOWN`.
- **`rotate`**: a member removed before the rotation reads nothing written after it. A removal by
  an admin or the owner rotates the key already, so call `rotate` for any other time.
- **`leave`** removes you from the members, drops the handle from your list on every device and
  closes it here. It throws `INVALID` for the last owner of a handle others are in.
- **`cancel`** takes any invite for that handle and stops the join on all your devices. The
  waiting `open` rejects with `CANCELLED`.

### Join

```js
const room = await cero.open(me.room, { invite })
```

A room you are already in opens right away. A new join moves through `ASKING`, `JOINING` and `IN`.

| Error                        | Next step                                                                                 |
| ---------------------------- | ----------------------------------------------------------------------------------------- |
| `TIMEOUT`                    | After 30 seconds. The join goes on across restarts: [watch it](handles.md#join-a-handle). |
| `NETWORK_ERROR`              | Retry with the same invite. A different invite replaces the waiting join.                 |
| `DENIED`                     | Read `err.reason` or the row's `reason`.                                                  |
| `EXPIRED` / `INVALID_INVITE` | Ask for a new invite.                                                                     |

See [join retries and refusals](handles.md#join-a-handle) and [when rows disappear](handles.md#leave-a-handle).

### Invite options

| Option    | Default       | Meaning                                                                          |
| --------- | ------------- | -------------------------------------------------------------------------------- |
| `role`    | `'member'`    | `'owner'`, `'admin'`, `'member'` or `'reader'`.                                  |
| `ttl`     | never expires | Milliseconds, or a duration such as `'12h'` or `'2d'`.                           |
| `reuse`   | `false`       | `true` lets any number of people join.                                           |
| `confirm` | `false`       | `true` holds each join in `room.requests` until a member accepts or declines it. |
| `data`    | `null`        | A `Uint8Array` the joiner reads before joining.                                  |
| `to`      | anyone        | The id of the one member it lets in.                                             |
| `from`    | none          | A handle you and `to` share. The invite reaches them there.                      |
| `nearby`  | `false`       | `true` also shows it to the devices linked over Bluetooth. Needs `confirm`.      |

- A `role` above your own throws `DENIED`. Any other value throws `INVALID`.
- With `reuse`, people join as `'member'` or below (`INVALID` above).
- The joiner reads `data` with `Invite.parse(invite).data` from `@cero-base/core/invite`.
- With `to`, a join by anyone else is `DENIED`. `to` with `reuse` or `confirm` throws `INVALID`.
- `nearby` without `confirm`, or on a device invite, throws `INVALID`. See
  [Show a handle to nearby devices](network.md#show-a-handle-to-nearby-devices).
- Options that are not a plain object throw `INVALID`.

### Roles

| Role     | May                                      |
| -------- | ---------------------------------------- |
| `owner`  | everything; whoever created the handle   |
| `admin`  | write, invite, remove members, set roles |
| `member` | write, invite                            |
| `reader` | read                                     |

Admins and owners can [change a lower-ranked member's role](handles.md#set-roles) or
[remove a member or device](handles.md#remove-a-member). A member made reader loses write access
immediately.

## App and device

Each of these resolves to `undefined`.

| Call                                      | Tells Cero                      |
| ----------------------------------------- | ------------------------------- |
| `cero.suspend(me)`                        | The app goes to the background. |
| `cero.resume(me)`                         | The app is back.                |
| `cero.activate(room)`                     | The handle is in use.           |
| `cero.activate(room, false)`              | The handle is idle.             |
| `cero.discover(me, on = true, { topic })` | Start or stop Bluetooth.        |

- **`suspend`** gives a write no peer has taken yet 2 seconds to reach a connected one. Then
  network, storage and radio pause, and every `status.suspended` reads `true`.
- `suspend` and `resume` throw `INVALID` on a handle.
- **`activate`** ranks the handle first for finding peers and announcing itself. With `false`,
  it ranks last and gets a slot only when one is spare, until new data lands in it.
- **`discover`** without `topic` uses the startup default. Invalid options throw `INVALID`. The
  setting is not saved between starts.

[Watch nearby devices](network.md#watch-nearby-devices) or read the list once:

```js
await cero.discover(me, true)
const { data: devices } = await cero.get(me.nearby)
const { data: status } = await cero.get(me.status)
if (status.nearby === cero.STATUS.ON) console.log(devices.length, 'devices nearby')
```

## Calls

A **line** is this device's place in the call of one room. [Enable calls](calls.md#add-it) for
the handle type first. In the UI, pass a microphone or camera `MediaStream` when you dial. Media
stays in the UI.

```js
const { data: ongoing } = await cero.get(room.calls, { endedAt: 0 })
const line = await cero.calls.dial(room, { stream })
const { data: current } = await cero.get(line.call)
const peers = cero.watch(line.peers, { status: cero.STATUS.CONNECTED })
peers.on('error', (err) => console.error(err.code))
peers.on('data', ({ data }) => renderPeers(data))
```

| Call                                         | Result                                                 |
| -------------------------------------------- | ------------------------------------------------------ |
| `cero.calls.dial(room, { to, stream })`      | Starts or joins the call. Resolves to the room's line. |
| `cero.calls.mute(line.audio)`                | Mutes the microphone. Pass `false` to unmute.          |
| `cero.calls.share(line, stream)`             | Replaces camera and microphone, keeping mute settings. |
| `cero.calls.share(line.screen, stream)`      | Shares a screen.                                       |
| `cero.calls.decline(room, ring, { reason })` | Stops ringing on all your devices.                     |
| `cero.calls.leave(line)`                     | Leaves on this device. The last device ends the call.  |
| `cero.calls.end(line)`                       | Ends the call for everyone.                            |

- `dial` returns the same open line each time for a room. See
  [who rings and dial errors](calls.md#make-a-call).
- Mute `line.video` for the camera. Pass `null` to either [share target](calls.md#mute-and-share)
  to stop sending.
- `decline` puts the reason in the call's `denied`. Several devices calling `end` at once end it once.
- The other controls resolve to `undefined`. `line.signal` aborts on close, and mute, share and
  end then throw `CLOSED`.

| Read or watch                             | Result                                                                           |
| ----------------------------------------- | -------------------------------------------------------------------------------- |
| `line.call`                               | The current call row or `null`.                                                  |
| `line.peers`                              | [Remote devices](calls.md#follow-a-call), including connection status and media. |
| `line.audio`, `line.video`, `line.screen` | Whether this device is sending on that lane, or `null` after close.              |
| `me.local.rings`                          | [Incoming calls](calls.md#ring) on this device.                                  |
| `me.local.lines`                          | [Rooms to rejoin or leave](calls.md#after-a-crash) after a crash.                |

Direct writes to `room.calls` and `room.participants` throw `REFUSED`. The extension changes them
through its actions `callStart`, `callJoin`, `callLeave`, `callEnd`, `callDeny`, `callBeat` and
`callLane`.

## Mail

Mail reaches anyone with an address, even without a shared room. An address comes from a secret,
and whoever holds the secret receives. `me` and an open room send from the same mailbox and
identity. Register receivers in the worker or in process.

```js
import crypto from 'hypercore-crypto'

const secret = crypto.randomBytes(32)
const address = cero.derive(secret)
const stop = cero.receive(me, secret, async (data, { id, from, device }) => {
  await saveMessage(id, data, from, device)
})
```

Share only `address`. On the sender's device, `await cero.send(me, address, data)` resolves once
the message is queued. An invalid address throws `INVALID`.

- **Receiving.** `saveMessage` is your code. Use the message id to handle repeats safely. Cero
  verifies the sender and device, and drops invalid signatures.
- **Stopping.** Call `await stop()`, or pass `{ signal }` as the fourth argument to `receive`. A
  message interrupted mid-handling comes back after a restart. Handled ids are remembered for 30 days.
- **Delivery.** Cero retries across restarts until a device or mirror stores the message. A
  mirror returns the newest 32 waiting messages per address.
- **Storage.** Both ends keep copies by default. Pass `{ keep: false }` as the fourth argument
  to `send` or `receive` to erase the local copy after delivery or handling. Interrupted reads
  and mirror copies can remain.

If the sender erases its copy after the first delivery, devices with the secret that check later
can miss the message. Save shared results in a handle.

## tx

`cero.tx(ctx, fn)` commits the writes `fn` makes through `batch` together, and resolves to what
`fn` returns.

```js
const count = await cero.tx(room, async (batch) => {
  const { data } = await cero.get(batch.messages)
  await cero.put(batch.messages, { text: 'one' })
  await cero.put(batch.messages, { text: 'two' })
  return data.length
})
```

- If `fn` throws or a write is refused, none of the writes land.
- Take the `batch` argument and await every write inside `fn`. A missing argument, a late write
  or a call to `rotate` inside throws `INVALID`.
- Reads see committed rows. Partial edits to the same row combine in order. Writes made directly
  through `room` commit on their own, and other writers can commit while `fn` runs.
- `tx` runs in the worker or in process, not in a UI client.

## Hooks

A **hook** is a rule every peer runs inside each write to a ref.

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

`cero.hook(ref, { before, after }, { signal })` registers one rule or both on a shared
collection, single or action. It returns a function that removes this registration; a second
call does nothing.

- Register hooks in an extension's `setup`, on a type ref as above. Then every device and worker
  runs the same rules on every handle of the type before any write applies. A hook added later
  sees only later writes.
- A handle itself, a `local` ref or a live ref such as `me.logs` throws `INVALID`.
- Hooks run in the worker or in process, never in a UI client.
- TypeScript extensions can import `HookContext`, `Context`, `Ref`, `Row`, `SingleResult`,
  `ListResult` and `Line` as types from `@cero-base/cero/extensions`.

**`before`** runs before a write or action lands: return `false` to refuse it, or change
`ctx.row`. **`after`** runs after it lands, in the same transaction, and writes related rows with
`ctx.put`, `ctx.set` and `ctx.del`. On an action, `after` is what it does. Both receive a `ctx`:

| `ctx`                      | Holds                                                     |
| -------------------------- | --------------------------------------------------------- |
| `op`                       | `'put'`, `'set'`, `'del'`, or the action's name.          |
| `name`                     | The ref's name.                                           |
| `row`                      | The row being written.                                    |
| `existing`                 | The stored row, or `null`.                                |
| `id`                       | The row's id, on a collection.                            |
| `memberId`, `role`         | Who writes.                                               |
| `device`                   | The writer's device, its id in `devices`.                 |
| `ts`                       | The write's time in milliseconds, the same on every peer. |
| `get`, `put`, `set`, `del` | Read and write other rows within this write.              |

- **`op`**: `cero.set` on a collection is an upsert and applies as `'put'`, unless `{ upsert: false }`.
- **`row`** is merged with the stored row on a `'set'`, `null` on a `'del'`, and the action's
  data on an action.
- **`memberId`** and **`role`** are `null` on a builtin until the writer is a member: on a join,
  a claim or a handle's first write.
- **`get`, `put`, `set`, `del`** take a ref name or a ref. Writes use the writer's rank and `own`
  permissions. Shared app rows keep `createdBy` and record the current writer in `updatedBy`.
  `put` resolves to `{ data }` with the stored row.

What refuses a write:

- A `false` from `before`, or a throw from either rule, refuses the write on every peer. The
  writer's call rejects with `REFUSED` (`err.rule` is `'hook'`, in process), and its whole batch
  is dropped.
- A `ctx` write the writer may not make refuses the whole write, like a throw.
- A hook on `me.room.files` covers file metadata in every room of that type. Refusing the write
  leaves the file list and related rows unchanged.
- Hooks fire on the builtin refs too. A join is a `'put'` on `members`, `devices` and `requests`,
  a role change a `'set'` on `members`, and a removal a `'del'`. A hook that writes on every join
  must check `ctx.role` first, or it refuses the joins of readers.
- A hook must give the same result on every peer. It reads `ctx` only, never a clock, random
  numbers or device state. The verbs you import throw `INVALID` inside it: use the ones on `ctx`.

## Devices

Link a new device to your identity with a device invite. It needs no recovery phrase.

```js
// on a device of yours
const invite = await cero.invite(me) // show it, a QR code or a link
for await (const { data } of cero.watch(me.requests, { status: cero.STATUS.ASKING })) {
  for (const request of data) await cero.accept(me, request) // once the user compared request.id
}

// on the new one: the same identity, no phrase on it
const phone = await cero('./data', spec, { invite, onpairing: (id) => show(id) })
```

| Call                                     | Resolves             | Notes                                                                     |
| ---------------------------------------- | -------------------- | ------------------------------------------------------------------------- |
| `cero.invite(me, { ttl })`               | the invite, a string | For one device, confirmed by hand. `ttl` defaults to `'2h'`.              |
| `cero.accept(me, request)`               | `undefined`          | Links the device of a `me.requests` row.                                  |
| `cero.decline(me, request, { reason })`  | `undefined`          | Its `cero()` rejects with `DENIED`.                                       |
| `cero.switch(me, { invite, onpairing })` | the new `me`         | [Links from an app already open](#switch-an-open-app).                    |
| `cero.reveal(me)`                        | the phrase           | The recovery phrase, 12 or 24 words.                                      |
| `cero.set(me.devices, { id, name })`     | `{ data }`           | Names a device.                                                           |
| `cero.erase(me.device)`                  | `undefined`          | Removes this device, but never your last one, and erases its local store. |
| `cero.del(me.devices, id)`               | `undefined`          | [Removes a lost device](identity.md#remove-a-device).                     |

- **`accept(me, request)`** on a request already settled throws `UNKNOWN`.
- **`reveal`** works on the device that created the identity, or recovered it with the phrase. A
  linked device has none: `INVALID`.
- **`set(me.devices, …)`**: each of your devices can name itself and any other of yours that is
  not removed. Only `name` changes on another's row. A device of someone else is `REFUSED`.
- **`del(me.devices, id)`** blocks the lost device's key. The root and affected open handles
  rotate their keys.

## Recovery

`cero.peek(dir, spec, { storageKey })` checks what the data directory holds without opening it.
For an encrypted store, pass the same `storageKey` to `peek` and `cero()`.

```js
const setup = await cero.peek('./data', spec)
const me = await cero('./data', spec, { phrase: setup ? null : phrase })
```

| `setup`                                        | On launch                                                                          |
| ---------------------------------------------- | ---------------------------------------------------------------------------------- |
| `null`                                         | Create, recover or link. Here `phrase` is user input or `null` for a new identity. |
| `cero.SETUP.READY`                             | Reopen the existing identity.                                                      |
| `cero.SETUP.RECOVERING` / `cero.SETUP.LINKING` | Resume without asking for the phrase or invite again.                              |

### Switch an open app

`cero.switch` replaces the identity on this device while the app runs, and resolves to the new
`me`. Ask the user first: a successful
[switch to a different identity](identity.md#switch-to-another-identity) **deletes the old local
data**, including keys and handles. A failed switch keeps the old store. Keep the returned `me`
and use its current device for any later erase. Closing `me` leaves the store intact.

| Call                                     | Behavior                               |
| ---------------------------------------- | -------------------------------------- |
| `cero.switch(me, { phrase })`            | Recovers an identity with its phrase.  |
| `cero.switch(me, { invite, onpairing })` | Links to an identity without a phrase. |

- The current identity's phrase returns `me` unchanged. A missing or invalid phrase throws
  `REQUIRED` or `INVALID`.
- `onpairing` receives the request id. Approval can take until the invite expires. An invalid or
  refused link throws `INVALID_INVITE` or `DENIED`.
- `pairing.timeout` limits recovery, and registration after approval (`TIMEOUT`). Closing `me` or
  starting another switch interrupts the wait (`CLOSED`).

## Extensions

An [extension](extensions.md) adds schema and rules that every device runs. It is an object with
an optional `name` and any of these fields. A function alone is short for `{ setup: fn }`.

- **`schema`** adds refs, or adds fields to a builtin with `t.extend`. Pass an object, or a
  function that receives the app's handle types. The app's own declarations win.
- **`setup(me)`** runs once per root. Register hooks here so they see the first write. Verbs
  called during setup wait for the root to open.
- **`open(handle)`** runs when this device creates, joins or reopens a handle. Concurrent opens
  of one handle share one run.

Both can be async. Return a cleanup function or an object with `close()`. Cero waits for them
before returning the context, and for cleanup when closing it.

| In `build`                           | What runs                                  |
| ------------------------------------ | ------------------------------------------ |
| `{ extensions: '../extensions.js' }` | The `extensions` that module exports.      |
| `{ extensions }`, an inline list     | That list. Pass the same list to `cero()`. |
| `{ extensions: [] }`                 | None, at build and at open.                |
| neither                              | The bundled sync extensions.               |

A module path is relative to the spec directory. The build folds in its schema and the spec
imports it, so every process runs the same list. With an inline list, `cero()` without the list
throws `INVALID`.

## @cero-base/cero/build

`build(specDir, schema, { ns, extensions, operators })` turns your schema into a **spec**, the
generated code Cero opens. Run it after changing the schema or operator names.

```js
import { build } from '@cero-base/cero/build'
import { schema } from './schema.js' // your plain object of declarations

await build('./spec', schema, { extensions: '../extensions.js' })
```

It writes `index.js` with the named exports `spec`, `meta` and `operators`. `ns` prefixes the
schema ids and defaults to `'cero'`. Keep `specDir` between builds of the same app, since each
build reads the history it records. A build throws `INVALID` on a
[reserved name](schema.md#reserved-names), on `t.extend` of anything but a builtin, and on a
redeclared builtin field.

### Generated entry points

| Module             | Use                                                                     |
| ------------------ | ----------------------------------------------------------------------- |
| `./spec/index.js`  | Import `spec` for `cero(dir, spec, opts)` in process.                   |
| `./spec/worker.js` | Import `serve` and call `serve(ipc, { storage, onlog })`.               |
| `./spec/client.js` | Import `cero` and call `cero.peek(ipc)` or `cero(ipc, opts)` in the UI. |

Import `operators` from `./spec/client.js` in the UI or `./spec/index.js` in process. Register a
module with `{ operators: '../operators.js' }`, or pass `{ operators }` at build and startup. See
[Operators](operators.md) for a complete example.

Build both sides from one spec. The worker checks the spec's signature at startup and rejects a
mismatch with `INVALID`. For a spec chosen at runtime, the next two entry points take it as an argument.

## @cero-base/cero/server

```js
import { serve } from '@cero-base/cero/server'

// ipc: the worker's end of the pipe to the UI; spec from build()
const server = await serve(ipc, spec, { storage: './data', name: 'laptop' })
```

`serve(ipc, spec, opts)` runs Cero in a worker and resolves to a ready `Server`, connected to the
UI through `ipc`, a two-way stream. `opts.storage` is the data directory: without it, `serve`
throws `REQUIRED`. The other options are the [startup options](#cerodir-spec-opts).

- **New store.** The first client chooses how to create or recover the identity.
- **Existing store or unfinished setup.** The worker opens it at once, and connecting clients
  wait. If opening fails, `onerror` receives the error and the next connection retries.
- **Background errors** go to each connected client, or to the worker's `onerror` when none is connected.

## @cero-base/cero/client

```js
import { cero } from '@cero-base/cero/client'

// The UI can check the store before starting a new identity.
const held = await cero.peek(ipc, spec)
const me = await cero(ipc, spec, { onerror: (err) => console.error(err.code) })
```

`cero(ipc, spec, opts)` connects the UI to the worker and resolves to `me`. `cero.peek(ipc, spec)`
checks the store first without creating an identity. Reuse the connection for both. On first
launch, choose how to start:

| Goal                | Client options                                |
| ------------------- | --------------------------------------------- |
| Create an identity  | Omit `phrase` and `invite`.                   |
| Recover an identity | Pass `{ phrase }`.                            |
| Link a new device   | Pass `{ invite }` and optionally `onpairing`. |

The client also takes `webrtc`, [`push`](#cero-baseceropush) and `onerror`. To change an
existing identity, use `cero.switch`. The package also exports `t`, `Client` and the verbs the UI
supports.

**What runs where?**

- **UI.** `me` has `id`, `device`, `local` and its refs. A handle has `id`, `type` and its refs.
  A line has `id`, `signal` and its refs. Media streams stay in the UI, where `share` and `mute`
  act on the tracks immediately.
- **Worker.** `hook`, `tx`, `derive` and `receive` run only here. The other verbs return the same
  values as in process. The UI can read `status`, `nearby` and `requests` and call
  `cero.reveal(me)`.
- **Errors.** Failed calls reject in the UI, and background errors reach `onerror`. Both carry a
  `level` and, when available, `message`, `stack`, `code`, `reason`, `rule` and `fatal`. Keep
  these private. Use [structured logs](errors.md#structured-logs) for diagnostics.

## @cero-base/cero/extensions

```js
import { cero, sync, bundled, calls, pulse } from '@cero-base/cero/extensions'
```

Import from here in an extension bundled with a spec. It exports `cero`, `t`, `bundled` (the two
default sync extensions), `extensionsOf(spec, list)`, `operatorsOf(spec)` and the factories
below. The `calls` export creates the extension; the call controls are on `cero.calls`.

| Extension                     | Declares                                                                  | Does                                                         |
| ----------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `sync('profile', { fields })` | A root `profile` single, `{ name, ...fields }`, and `fields` on `members` | Copies your `profile` onto your member row in each handle.   |
| `sync('handles', { fields })` | `fields` on `handles`                                                     | Copies each handle's `profile` onto its row in `me.handles`. |
| `calls({ types })`            | `calls`, `participants` and their actions, `me.local.rings`               | Turns on [call controls](#calls) in all or the listed types. |
| `pulse(key)`                  | `local.pulses`, `{ heard }` by handle id, and its own fields              | Wakes handles closed here when another device writes.        |

- `sync('profile')` copies on open and on every change. Handles closed on this device get the
  change in the background.
- `sync('handles')` also writes a new handle's name into its `profile`. The handle type must
  declare its own `profile` single with `name` and the `fields`.
- `pulse(key)` tells the service at `key` about this device's writes. See
  [Network](network.md#bring-closed-handles-up-to-date).
- `fields` defaults to `{ avatar: t.string }` in both `sync` extensions. A `t.file` field is
  copied with its file and resolves where it lands: `sync('profile', { fields: { avatar: t.file } })`.

## @cero-base/cero/push

A push tells a device about new data in a handle, even while the app is closed.
[Push notifications](network.md#push-notifications) walks through the complete setup.

- In the UI, import `firebase` from `@cero-base/cero/push/firebase` and pass it to the generated
  client: `cero(ipc, { push: firebase(messaging()) })`.
- In the notification worker, import `push` from `@cero-base/cero/push` and export the handler
  that `push(spec, show)` returns.

| Export                                        | What it is                                 |
| --------------------------------------------- | ------------------------------------------ |
| `push(spec, show)`                            | The notification worker's handler.         |
| `verify(me, payload)`                         | Checks a push in a running app.            |
| `receive(dir, spec, payload, { storageKey })` | Checks a push from a closed app's storage. |
| `firebase(messaging)`                         | Firebase as the client's `push` option.    |

- **`push`**: for new data, `show` returns `{ title, body }`, or `{}` to stay silent. A missing
  `show` throws `INVALID`. [Configure the worker](network.md#4-handle-a-notification-while-the-app-is-closed).
- **`verify`** resolves to `{ id, type, name, newer, ref, row }`, or `null` for an unknown or
  invalid push.
- **`receive`** opens the storage read-only. Pass `storageKey` as `cero()` took it.
- **`firebase`** takes `@react-native-firebase/messaging`: pass `messaging()`. It hands over the
  pushes that arrive while the app is in front; the push worker answers the rest. Any
  `{ subscribe(topic), unsubscribe(topic), on('push', fn) }` works as a messaging service.

## Schema types

Declare your data as a plain object of `t` types and pass it to [`build`](#cero-basecerobuild).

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

| Declaration                  | Meaning                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------ |
| `t.string`, `t.bool`         | String, boolean.                                                               |
| `t.uint`, `t.int`            | Unsigned and signed integers.                                                  |
| `t.bytes`                    | Bytes.                                                                         |
| `t.json`                     | Any JSON value.                                                                |
| `t.fixed32`, `t.fixed64`     | Fixed-width bytes, for keys and hashes.                                        |
| `t.file`                     | A file id from `cero.put(ctx.files, …)`. Reads give `{ id, type, size, url }`. |
| `t.required(type)`           | A required field. Fields are optional by default.                              |
| `t.later(x)`                 | Holds back a field, collection, single or action until a later release.        |
| `t.single(fields, opts)`     | One record, written with `set` and read without an id.                         |
| `t.collection(fields, opts)` | Rows by `id`.                                                                  |
| `t.action(fields, opts)`     | A write that stores no row. Its `after` hooks are what it does.                |
| `t.extend(fields)`           | Extra fields on a builtin.                                                     |

- With `t.later`, handles stay at the version before it. See
  [Schema](schema.md#hold-back-what-a-release-adds).
- `t.collection` options: `indexes` names field lists to query by. With `own: true`, anyone who
  writes adds rows, only a row's author changes or deletes it, and admins and owners moderate
  (`REFUSED` otherwise).
- `push: true` on a collection, single or action [sends a notification](schema.md#push-a-notification-on-a-write)
  on each write.
- `t.extend` works on `members`, `devices`, `invites`, `requests`, `handles` and `files`.
  Redeclaring a base field throws.

A plain object is a handle type: `room` above gives `me.room`. Handle types nest one level. The
`local` block stays on this device.

## Next

- [Errors](errors.md): every code these calls throw, and what to do.
- [Data](data.md): the operators at work.
- [Core primitives](core.md): the layer underneath.
