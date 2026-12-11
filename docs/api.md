# API reference

[Docs](README.md) · Previous: [How it works](how-it-works.md) · Next: [Errors](errors.md)

Every export of Cero (`@cero-base/cero`) and its subpaths: each operator, option, builtin ref and status field.

```js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js' // written by build(), see Schema

const me = await cero('./data', spec, { name: 'laptop' })
const room = await cero.open(me.room, { name: 'general' })
await cero.put(room.messages, { text: 'hi' })
const { data } = await cero.get(room.messages, { limit: 20 })
```

## The package

| Export                                                             | What it is                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero(dir, spec, opts)`                                            | Opens this device's data and resolves the root context, `me`.                                                                                                                                                                                                                                |
| the 31 operators                                                   | `put`, `set`, `get`, `del`, `watch`, `call`, `open`, `tx`, `invite`, `revoke`, `rotate`, `accept`, `deny`, `leave`, `close`, `cancel`, `suspend`, `resume`, `activate`, `deactivate`, `phrase`, `nearby`, `receive`, `before`, `after`, `dial`, `end`, `mute`, `unmute`, `share`, `unshare`. |
| `t`, `schema`                                                      | The field types and the wrapper `build` takes.                                                                                                                                                                                                                                               |
| `restore(me, phrase)`, `link(me, invite)`, `peek(dir, spec, opts)` | Recovery, linking and the first-run check.                                                                                                                                                                                                                                                   |
| `Handle`, `Ref`, `Local`                                           | The classes behind a context, a ref and `me.local`.                                                                                                                                                                                                                                          |

Everything but the classes is also a property of `cero`, so one import covers an app: write `cero.put`, never an aliased import. The subpaths are `/build`, `/server`, `/client`, `/extensions`, `/push` and `/push/firebase`, below.

## cero(dir, spec, opts)

Opens the data under `dir/main`, creating it on the first run, and resolves `me`. `dir` must be a non-empty string (`INVALID`); `spec` is what `build` wrote (`REQUIRED`).

| Option            | Default                                                 | Meaning                                                                                                                                                                                                                                                                                                                                                                |
| ----------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`            | `null`                                                  | This device's name: written to its `me.devices` row on its first open, and read back as `me.device.name` for this call.                                                                                                                                                                                                                                                |
| `isMobile`        | `false`                                                 | Written with the name to this device's row on its first open.                                                                                                                                                                                                                                                                                                          |
| `phrase`          | none                                                    | The identity's BIP-39 phrase, as `cero.phrase(me)` gives it; not BIP-39 is `INVALID`. On a new `dir` it recovers that identity from another of its devices, and stores it. A set-up `dir` takes only its own: another is `INVALID`, switch with `cero.restore`.                                                                                                        |
| `invite`          | none                                                    | A device invite, as `cero.invite(me)` gives it on another device of yours. On a new `dir` this device asks in and waits, up to `recoveryTimeout`, for a device of that identity to `cero.accept` it; then it is that identity, with no phrase. `TIMEOUT` keeps the request: the next `cero(dir, spec)` resumes it. `DENIED` when refused. A set-up `dir` is `INVALID`. |
| `onrequest`       | none                                                    | With `invite`: `(id) => {}`, called with the request's id as it is sent, the same id the accepting device sees in `me.requests`. Show it on both screens.                                                                                                                                                                                                              |
| `words`           | `12`                                                    | The phrase length of a fresh identity, `12` or `24`.                                                                                                                                                                                                                                                                                                                   |
| `recoveryTimeout` | `30000`                                                 | How long recovery waits, in ms, to find another device of yours and be let in, `0` for as long as it takes. Past it: `TIMEOUT`.                                                                                                                                                                                                                                        |
| `keepOpen`        | `16`                                                    | How many handles stay open after their last close, so a reopen gets them as they are. One more closes the least recently used. `0` closes a handle with its last close.                                                                                                                                                                                                |
| `storageKey`      | none                                                    | 32 bytes that encrypt the seed, this device's key, pending joins and the `local` scope at rest. The keys of each database stay readable in `dir`, so keep `dir` private. Keep `storageKey` in the OS keychain: Cero never stores it.                                                                                                                                   |
| `channel`         | none                                                    | Only peers on the same channel meet. `dir` keeps the first channel it is opened with: another, or none, then throws `CHANNEL_MISMATCH`.                                                                                                                                                                                                                                |
| `mirrors`         | `[]`                                                    | Mirror keys, strings or bytes. Handles, files and join replies wait on them, so devices sync without being online together.                                                                                                                                                                                                                                            |
| `relayThrough`    | none                                                    | Blind relay keys, strings or bytes. Two devices that cannot connect direct, as on mobile carriers, connect through one; it forwards encrypted bytes and reads nothing. A connection goes through one when a direct one failed or this device is behind a randomizing NAT.                                                                                              |
| `firewall`        | none                                                    | `(remotePublicKey, payload) => boolean`: `true` refuses an incoming connection. Runs on the side that calls `cero()`: a function cannot cross RPC.                                                                                                                                                                                                                     |
| `bootstrap`       | the public DHT                                          | `[{ host, port }]` DHT nodes, for a test network.                                                                                                                                                                                                                                                                                                                      |
| `presence`        | `{ active: 8, idle: 30000, known: 8, connections: 40 }` | How many handles search and announce at once besides the ones in use, the ms one stays on after its last use, or keeps its slot, how many devices a handle keeps to dial by their keys, 0 for none, and how many connections the device keeps at once. The root always searches.                                                                                       |
| `bluetooth`       | `{}`                                                    | Bluetooth at start: `on` (`false`), `topic` (the default one, else the channel's own), `pipe` (`'l2cap'` or `'gatt'`, both peers must match), `maxOutbound`, `maxInbound`. The radio is always there; the app turns it on and off with `cero.nearby`.                                                                                                                  |
| `extensions`      | the spec's                                              | The extensions this instance runs, in place of the ones the spec carries. See [Extensions](#extensions).                                                                                                                                                                                                                                                               |
| `webrtc`          | a window's own                                          | Where Cero runs in the UI itself: the WebRTC calls run their media on, `require('react-native-webrtc')` on a phone. A worker has none, and joins calls without media. See [Calls](calls.md).                                                                                                                                                                           |
| `onerror`         | the console                                             | Where background errors go. See [Errors](errors.md).                                                                                                                                                                                                                                                                                                                   |

## Contexts

`me` and each handle are contexts: they hold state, and every act on one is an operator.

| Member        | On     | Holds                                                                                                                                                                                        |
| ------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`          | both   | `me`: your identity id. A handle: its id. Both z32.                                                                                                                                          |
| `device`      | root   | `{ id, name }`: this device's id in `me.devices`, and the `name` option of this `cero()` call. The stored name is on `me.devices`. `null` on a handle.                                       |
| `type`        | handle | Its handle type, such as `'room'`. `null` on the root.                                                                                                                                       |
| your refs     | both   | One ref per schema entry: `me.todos`, `room.messages`. A handle ref, `me.room`, lists the handles of that type you are in: `{ state }` lists the others, an id reads one whatever its state. |
| builtin refs  | both   | [Below](#builtin-refs).                                                                                                                                                                      |
| `local.<ref>` | root   | The schema's `local` block: `put`, `set`, `get`, `del` and `watch`, never replicated. No hooks, actions or `tx`.                                                                             |

A ref is a `Ref`, `{ handle, name, kind, schema, type }`, where `kind` is `'collection'`, `'single'`, `'action'` or `'handle'`, or `'lane'` on a [line](#calls). A type ref, `me.room.messages`, names that ref in every handle of the type and carries `type: 'room'`: hooks take it, reads and writes go through a handle's own refs.

### For extensions

An extension's `setup(me)` also reads these, in process only. App code sticks to the operators.

| Member           | On     | Holds                                                                                                                                                             |
| ---------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `identity`       | both   | The Core `Identity`: `id`, `publicKey`, `sign`.                                                                                                                   |
| `signal`         | both   | An `AbortSignal` that fires when the context closes.                                                                                                              |
| `children`       | root   | The handles open on this device, a `Set`.                                                                                                                         |
| `name`           | handle | The name this device created it with. handleSync keeps it in step with the handle's `profile`.                                                                    |
| `'handle'` event | root   | `(room, { name })` for each handle this device opens: created, joined or loaded. `name` is set only on create. The root is an event emitter: `on`, `once`, `off`. |

## Builtin refs

Every context carries these, undeclared. `t.extend` adds fields to the first six.

| Ref        | On    | Rows                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `members`  | every | `{ id, role, name, key, createdAt, updatedAt, index }`. `id` is the member's identity id.                                                                                                                                                                                                                                                                                                                                            |
| `devices`  | every | `{ id, memberId, name, isMobile, createdAt, updatedAt, index }`: each member's devices.                                                                                                                                                                                                                                                                                                                                              |
| `invites`  | every | `{ id, role, expires, reuse, confirm, to, createdAt, index }`: live invites. `id` is the invite's public id in hex; `expires` is ms since 1970, `0` for never. `to`, on one made for a single member, is their id.                                                                                                                                                                                                                   |
| `requests` | every | `{ id, identity, key, invite, role, admitted, expires, reply, createdAt, index }`: a join until the joiner has its keys. `id` is the joiner's writer, `identity` their identity key and `key` their device key, raw bytes, `invite` the invite id in hex. `{ admitted: false }` rows wait on `cero.accept` or `cero.deny`. On `me`, a device asking to be linked: `identity` is its own key until accepted.                          |
| `handles`  | every | `{ id, type, key, encryptionKey, name, createdAt, updatedAt, index, state, reason, by, invite, writer }`: on the root, your handles, which `me.room` reads by type. `state` is where you stand in it, `in` for one you are in. `writer` is the request of yours that stands while it asks, the id `requests` lists it under. A list holds the rows `in` unless the query names a `state`; a row read by id comes whatever its state. |
| `files`    | every | `{ id, name, memberId, type, size, url, index }`, and `from` on a copy of another context's file: files put into the context. `url` is served on this device.                                                                                                                                                                                                                                                                        |
| `status`   | every | One row, [below](#status). Read-only.                                                                                                                                                                                                                                                                                                                                                                                                |
| `nearby`   | root  | `{ id, device, name, isMobile }`: the devices linked over Bluetooth, one row each: `id` is the person's identity (your own other devices carry yours), `device` a key that stays the same for that device. `name` is their `profile`'s, else theirs in a handle you share and have open here, else `null`; `isMobile` is their device's option. Read-only.                                                                           |
| `topics`   | root  | `{ id, handle, type, name }`: the push topic of each handle, `id` the string a device subscribes to. Read-only.                                                                                                                                                                                                                                                                                                                      |

`status`, `nearby` and `topics` are computed on the device and never stored. A schema cannot declare `status` anywhere, nor `nearby` or `topics` at the root.

Each row of your own collections carries `id`, `memberId` (its author), `index` (insertion order), `createdAt` and `updatedAt` (ms) next to its fields. A `local` row carries `id`, `createdAt` and `updatedAt`.

### status

| Field       | Value                                                                                                                                                       |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `role`      | Your role here, `null` when you are not a member.                                                                                                           |
| `writable`  | `true` once this device can write here: its admission is in the view, so its own row reads back.                                                            |
| `epoch`     | The key in use, by number: `0` before the first rotation.                                                                                                   |
| `suspended` | `true` between `cero.suspend(me)` and `cero.resume(me)`.                                                                                                    |
| `behind`    | `0`, or the version of a newer app this handle or the root is at: this device reads, and its writes throw `BEHIND`, until it updates.                       |
| `version`   | The version of the app this handle is at, which `cero.supports` answers from. An owner's or an admin's device on a newer app moves it forward.              |
| `nearby`    | The radio: `'on'`, `'off'`, `'waiting'`, `'starting'`, `'unauthorized'` or `'unsupported'`.                                                                 |
| `topic`     | On a handle, its push topic: the discovery key in hex. The string a device subscribes to for pushes about it.                                               |
| `owed`      | `true` while this device waits for keys it asked the other devices for: it reads and writes on with the keys it holds, and reads the rest once they arrive. |

## Data

| Call                                        | Resolves                                                                | Notes                                                                                                                                                                                                                                                         |
| ------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.put(ref, row)`                        | `{ data }`, the stored row                                              | Insert into a collection, or overwrite by `id`, keeping its `createdAt`. Stamps `id` when missing, and `createdAt` and `updatedAt` over any you pass. On a single `INVALID`: a single is written with `set`.                                                  |
| `cero.put(ctx.files, { data, type, name })` | `{ data }`: the file's `{ id, type, size, url }`, and `name` when given | `data` is the bytes, `type` a MIME type.                                                                                                                                                                                                                      |
| `cero.set(ref, row, { upsert })`            | `{ data }`, or `null` when `{ upsert: false }` finds no row             | Merge over the stored row, keeping `createdAt`. On a collection it inserts when `id` is new or missing, unless `{ upsert: false }`.                                                                                                                           |
| `cero.get(ref)` on a single                 | `{ data }`, the row or `null`                                           |                                                                                                                                                                                                                                                               |
| `cero.get(ref, id)`                         | `{ data }`, the row or `null`                                           | On a handle ref, that handle's row in your list.                                                                                                                                                                                                              |
| `cero.get(ref, query)`                      | `{ data, total, size }`                                                 | `size` rows in `data`. `total` counts every match, or is `null` when `limit` filled the page: add `total: true` to count anyway. On a handle ref, your handles of that type.                                                                                  |
| `cero.del(ref, id)`                         | `undefined`                                                             | Delete by id. `cero.del(ref)` clears a single.                                                                                                                                                                                                                |
| `cero.watch(ref, query, { signal })`        | a `Readable`                                                            | Each item is what `get` returns at that moment; `query` may be an id. [Below](#watch).                                                                                                                                                                        |
| `cero.call(ref, data)`                      | `undefined`                                                             | Run an action: its `after` hooks are what it does. `INVALID` when it has none on this device.                                                                                                                                                                 |
| `cero.supports(ref, field)`                 | `true` or `false`                                                       | Whether the handle has turned on a collection, a single or an action held back with `t.later`, or with `field` one of its fields. A write naming one it has not throws `UNSUPPORTED`. `ref` is on `me` or an open handle; a field the ref lacks is `UNKNOWN`. |

A write with a field the schema does not declare, or a row missing a `t.required` field, throws `INVALID` naming the field. Through an index, rows come back ordered by the index fields, then `id`; a range (`gt`, `gte`, `lt`, `lte`) in `id` order, reading only the page; otherwise in insertion order. `me.local` lists in `id` order.

| Query key                | Meaning                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------ |
| any field                | Equality: `{ done: false }`. An index whose fields are exactly these keys serves it. |
| `gt`, `gte`, `lt`, `lte` | Bounds on `id`.                                                                      |
| `limit`                  | At most this many rows.                                                              |
| `reverse`                | Last first.                                                                          |
| `search`                 | Every word must appear in some string field, case and accents ignored.               |
| `fields`                 | The fields `search` reads, every string field but `memberId` by default.             |
| `total`                  | `true` counts every match even when `limit` filled the page.                         |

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

| Call                                          | Resolves                      | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.open(ref, { name })`                    | the handle                    | Create one. `name` is optional.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `cero.open(ref, { id })`                      | the handle                    | Open one in your list. `UNKNOWN` when it is not there.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `cero.open(ref, invite)`, `(ref, { invite })` | the handle                    | Join. [Below](#join).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `cero.invite(room, opts)`                     | the invite, a string          | [Options below](#invite-options). With `to` and `from`, `room` appears in the list of `to`, a member of `from`, a handle you both are in, once their device has `from` open, with nothing called on their side: `DENIED` when you cannot write in `from`, `UNKNOWN` when they are not a member of `from` or none of their devices is there, `INVALID` with no `to`, with `data`, on `me`, or when they are already a member or have an invite there, `UNSUPPORTED` when `room` or `from` is at an older version of the app. [Handles](handles.md#invite-someone-you-know). On `me`: a device invite, see [Devices](#devices). |
| `cero.revoke(room, invite)`                   | `true` if it was live         | Takes the string `cero.invite` returned, or the `id` of its `room.invites` row. Its waiting requests are turned away. Needs remove: `DENIED`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `cero.accept(room, request, { role })`        | `undefined`                   | Let in a `room.requests` row. `role` is the invite's by default: above it `INVALID`, above your own `REFUSED`. `EXPIRED` past the invite's `ttl`. On `me`: link it.                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `cero.deny(room, request, reason)`            | `undefined`                   | Turn it away: the joiner's `open` rejects with `DENIED` and your `reason` as `err.reason`. On a ring, see [Calls](#calls).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `cero.rotate(room)`                           | `{ epoch }`                   | Rotate the key: a member removed before it reads nothing written after. A removal by an admin or the owner rotates it as it resolves; this is for any other time. Needs remove: `REFUSED`.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `cero.leave(room)`                            | `undefined`                   | Remove yourself from its members, drop it from your list on every device and close it here. `INVALID` on the root, and for the last owner of a handle others are in. `BEHIND` while the root is behind.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `cero.removed(room, id)`                      | `'removed'`, `'left'`, `null` | Whether a member is out for good, as this device has seen it: taken out, or left on her own. `null` for a member, someone let in again, a stranger, or a going that has not reached this device yet. [Handles](handles.md#removed).                                                                                                                                                                                                                                                                                                                                                                                           |
| `cero.close(ctx)`                             | `undefined`                   | Close a handle, or `me` and everything under it. The data stays.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `cero.cancel(me, invite)`                     | `true` if it ended a join     | Give up a join for good, from any device and with any invite to its room: its row reads `cancelled` until a launch of the device that asked after the room holds the cancel, 2 days at most, its waiting `open` rejects with `CANCELLED`, and its request leaves `requests` once that device is online. A join a member let in ends too, while its row reads `joining`: the row keeps no key.                                                                                                                                                                                                                                 |

`accept` and `deny` need the invite permission (`REFUSED`) and throw `UNKNOWN` for a request already settled or not seen yet.

### Join

`cero.open(me.room, invite)` resolves the handle once a member's device lets you in and hands over its keys. A handle already in your list resolves at once.

- After 30 s it rejects with `TIMEOUT` and the join goes on: its row stays, `cero.get(me.room, { state: 'asking' })` lists it, it resumes after a restart, and the row reads `in` once you are let in. `open` again with the same invite, on any device of yours, waits on the same row; `cero.cancel(me, invite)` ends it. The latest ask stands: `open` with another invite on another device of yours asks again, and the device that asked first takes its request back once it is online, its waiting `open` rejecting with `CANCELLED`.
- The join is a row of `me.room` from the start, read by its id like any other, and listed once it is `in`: `state` is `asking` until it is answered (no key yet, so it opens no handle), `joining` once the keys arrive, `in` once this device is seated. One not `in` after 2 days is cancelled at a launch. One that ends reads `denied` with its `reason`, `expired` or `cancelled`, and `open` with the same invite rejects with that code again. A `denied` or `expired` row, and a `removed` one, stays 2 days so the app can show why, then a launch deletes it; a `cancelled` row goes at a launch of the device that asked once the room holds the cancel, 2 days at most, and a leave deletes its row once the room holds it.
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

| Call                             | Resolves             | Notes                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cero.suspend(me)`               | `undefined`          | The app goes to the background: a write no peer has taken yet is given 2 s to reach a connected one, then network, storage and radio pause, and every `status.suspended` reads `true`. `INVALID` on a handle.                                                                                                                                                                                                                  |
| `cero.resume(me)`                | `undefined`          | The app is back. `INVALID` on a handle.                                                                                                                                                                                                                                                                                                                                                                                        |
| `cero.activate(room)`            | `undefined`          | The handle is in use: it ranks first on the swarm, searching and announcing.                                                                                                                                                                                                                                                                                                                                                   |
| `cero.deactivate(room)`          | `undefined`          | Rank the handle last: on the swarm only while a slot is spare, until something lands in it.                                                                                                                                                                                                                                                                                                                                    |
| `cero.phrase(me)`                | the phrase           | The recovery phrase, 12 or 24 words.                                                                                                                                                                                                                                                                                                                                                                                           |
| `cero.nearby(me, on, { topic })` | `undefined`          | The radio on (`true`) or off (`false`), on `topic` or else the default topic: the one `cero()` started with, or the channel's own. Anything else is `INVALID`. On, it links with the devices in range on the same channel and topic, and joins and sync run over those links as over the internet. Nothing is stored.                                                                                                          |
| `cero.receive(me, payload)`      | the handle or `null` | A push's bytes, verified against this device's data: `{ id, type, name, newer, ref, row }`, or `null` for a forged one, one about no handle here, or one from a device that may not write to the handle, as this device last had it open. `row` is what the write put, opened here with the handle's keys; `null` when the block did not fit the push. `INVALID` on a handle, and while suspended: the push worker reads then. |

## Calls

With the `calls()` extension in the build, every handle type has calls, or the `types` it names. [Calls](calls.md) walks through them.

```js
// room from cero.open, in a build with calls(); ana is a row of room.members
const line = await cero.dial(room, { to: [ana.id] })
for await (const { data } of cero.watch(line.peers)) render(data)
await cero.close(line)
```

| Call                                              | Resolves     | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.dial(room, { to, stream })`                 | a line       | Join the call going, where another device is heard on this device's clock, or start one, ringing the members `to` names by id, every other member who writes without it; with a call going, `to` rings those too. The same room gives the same line until it closes. `stream`, a `MediaStream` of the camera and microphone, goes to the others where WebRTC runs. `INVALID` without `calls()` on the handle's type, with a `to` that is not ids or a `stream` that is no `MediaStream`, `UNKNOWN` for a `to` that is no member, `NOT_WRITABLE` for a reader. A join that lands after the call ended is refused: `REFUSED` reaches `onerror` and the line closes. |
| `cero.watch(line.peers, query)`                   | a `Readable` | The other devices on the call, `{ id, member, stream, screen, audio, video, connected, level }`, as any watch: `changes: true` shows joins, leaves, mutes and media. `stream` is their camera and microphone and `screen` their shared screen, `MediaStream`s while `connected`, `null` otherwise and in a worker with no UI; `connected` is whether their media reaches this device, or in a worker whether it holds a connection to them; `level` is how loud they say they speak, 0 to 3. It finishes when the line closes. `cero.get(line.peers)` reads them once.                                                                                            |
| `cero.mute(lane)`, `cero.unmute(lane)`            | `undefined`  | `lane` is `line.audio` or `line.video`; anything else is `INVALID`. The track goes off, or back on, on this device at once, and every device on the call sees the flag.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `cero.share(line, stream)`                        | `undefined`  | Send `stream` as the camera and microphone, in place of the ones before, with the mutes kept. In a worker with no UI it does nothing. Not a line or `line.screen`, or no `MediaStream`: `INVALID`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `cero.share(line.screen, stream)`                 | `undefined`  | Send `stream` as a screen beside the camera: the others get it as `screen`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `cero.unshare(line)`, `cero.unshare(line.screen)` | `undefined`  | Stop sending the camera and microphone, or the screen; the call goes on and the app's tracks stay as they are.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `cero.close(line)`                                | `undefined`  | This device leaves; the call ends once no device is left on it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `cero.end(line)`                                  | `undefined`  | Ends the call for everyone on it. Not a line: `INVALID`. Two at once end it once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `cero.deny(room, ring, reason)`                   | `undefined`  | Turn down the call a row of `me.local.rings` rings for: your devices stop ringing, the call shows your `reason` in its `denied`, and it ends once every member it rang turned it down before anyone answered.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `cero.watch(me.local.rings)`                      | a `Readable` | `{ id, type, name, by, at, until }` for each room whose call rings this device: `id` is the room's, `by` who rang this member, `at` when, `until` its end, 45 s after this device first saw it, on its clock. A ring this device first sees more than 2 minutes after it rang does not ring.                                                                                                                                                                                                                                                                                                                                                                      |

A line has `audio`, `video`, `screen` and `peers` refs, an `id`, and a `signal` that fires as it closes, after its own `close`, an `end`, or the last device leaving; its connections close with it. `cero.end`, `cero.mute`, `cero.unmute`, `cero.share` and `cero.unshare` on a closed line are `CLOSED`. `calls()` declares, in each type it reaches, `calls`, `participants`, the actions `callStart`, `callJoin`, `callLeave`, `callEnd`, `callDeny`, `callBeat` and `callMute`, and `me.local.rings`; a write to the two collections from the app is `REFUSED`.

## Mail

Messages to an address, between any two devices, members of nothing in common. An address is a string to share; only whoever holds its secret receives what is sent to it.

```js
// the receiver, where cero runs: a secret of its own, and the address it shares
const secret = crypto.randomBytes(32)
const address = cero.address(secret)
const stop = cero.inbox(me, secret, async (data, { id, from, device }) => {
  // id: this message's, from: the sender's identity id, device: its device id, both verified
})

// the sender, given the address
await cero.send(me, address, { text: 'hi' })
```

| Call                                     | Resolves        | Notes                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.address(secret)`                   | the address     | Synchronous. One secret, one address.                                                                                                                                                                                                                                                                                                                                                                                         |
| `cero.send(me, address, data, { keep })` | `undefined`     | Any value, signed by this identity for that address. Resolves once the outbox keeps it; it is delivered in the background, sent again after a restart until a device or a mirror stored it, and waits on a mirror for an owner who is offline: a mirror hands over the newest 32 waiting for one address, so older ones beyond that are not delivered through it. Not an address: `INVALID`.                                  |
| `cero.inbox(me, secret, fn, { keep })`   | a stop function | `fn(data, { id, from, device })` for each message. A message stays until `fn` resolves; one it did not finish comes again on the next start, so one may arrive twice, never not at all, under the same `id`. One it finished does not come again for 30 days; one a mirror still announces after that comes again. Anything unsigned, tampered or signed for another address is dropped. The worker's: `INVALID` on a client. |

- **Kept by default.** Each message travels in a core of its own, kept on both ends. `keep: false` on `send` erases the sender's copy once a device or a mirror stored it; on `inbox`, it erases each message from this device once `fn` resolved. A message that was being read when the app was killed or its inbox stopped is read again on the next start, handed over or dropped as any other, and stays on the device whatever `keep` says. A mirror keeps its copy either way. Neither device's local store holds the value: the sender's keeps it sealed for the address, the receiver's keeps none.
- **One address, many devices.** Every device holding the secret receives. With `keep: false` on the sender, a device that comes late may find the message already erased: let the first one that handles it write what the others need into a handle they share.

## tx

```js
// room from cero.open, with a messages collection
const before = await cero.tx(room, async (tx) => {
  await cero.put(tx.messages, { text: 'one' })
  await cero.put(tx.messages, { text: 'two' })
  const { data } = await cero.get(tx.messages)
  return data.length // the room before the batch: neither new message yet
})
```

- `cero.tx(ctx, fn)` resolves what `fn` returns. Writes through `tx`, the context `fn` receives, land as one batch, or none do when one is refused. A write through `room` itself lands on its own, outside the batch.
- `fn` must take `tx` (`INVALID` otherwise). Reads through `tx` see what has landed, not the batch's own writes. A write through `tx` after `fn` returns is refused (`INVALID`): await every write inside `fn`.
- Atomic, not isolated: other writes, from this device or another, can land between `fn`'s reads and the commit.
- `cero.rotate` cannot run inside (`INVALID`). Not on a client.

## Hooks

```js
// extensions.js, for the room type in Schema types below
import { cero, profileSync, handleSync } from '@cero-base/cero/extensions'

const rules = {
  setup(me) {
    cero.before(me.room.messages, ({ op, row }) => {
      if (op !== 'del' && !row.text) return false // refused on every peer
    })
    cero.after(me.room.react, ({ row, put }) =>
      put('reactions', { messageId: row.messageId, emoji: row.emoji })
    )
  }
}

export const extensions = [profileSync(), handleSync(), rules]
```

A hook runs where the data lives: at apply, on every peer, inside the op's transaction. Register hooks in an extension's `setup` on a type ref, as above, so every device and worker runs the same rules on every handle of the type before any op applies. A hook added later sees only the ops applied after it.

| Call                               | Returns   | Notes                                                                                                                                     |
| ---------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.before(ref, fn, { signal })` | a remover | Runs before a write or action lands. Return `false` to refuse it; change `ctx.row` to change what lands.                                  |
| `cero.after(ref, fn, { signal })`  | a remover | Runs after it lands, in the same transaction: derive rows with `ctx.put`, `ctx.set`, `ctx.del`. On an action, it is what the action does. |

| `ctx`                      | Holds                                                                                                                                                                                                                                              |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `op`                       | `'put'`, `'set'`, `'del'`, or the action's name. `cero.set` on a collection is an upsert and applies as `'put'`, unless `{ upsert: false }`.                                                                                                       |
| `name`                     | The ref's name.                                                                                                                                                                                                                                    |
| `row`                      | The row being written, merged with the stored one on a `'set'`; `null` on a `'del'`; an action's data.                                                                                                                                             |
| `existing`                 | The stored row, or `null`.                                                                                                                                                                                                                         |
| `id`                       | The row's id, on a collection.                                                                                                                                                                                                                     |
| `memberId`, `role`         | Who writes. `null` on a builtin until the writer is a member: a join, a claim, a handle's first write.                                                                                                                                             |
| `device`                   | The writer's device, its id in `devices`.                                                                                                                                                                                                          |
| `ts`                       | The op's time, in ms, the same on every peer.                                                                                                                                                                                                      |
| `get`, `put`, `set`, `del` | The operators on the handle as it stands at this op, in its transaction. They take a ref name or a ref, and write as the op's writer: its rank and `own` rules apply, and rows carry its `memberId`. `put` resolves `{ data }`, the row it stored. |

- A `false` from `before`, or a throw from either, refuses the op on every peer: the writer's call rejects with `REFUSED` (`err.rule` is `'hook'`, in process) and its whole batch is dropped.
- A ctx write the writer may not make refuses the whole op, like a throw.
- Hooks fire on the builtin refs too: a join is a `'put'` on `members`, `devices` and `requests`, a role change a `'set'` on `members`, a removal a `'del'`. A hook that writes on every join checks `ctx.role` first, or it refuses the joins of readers.
- A hook is deterministic: it reads `ctx` only, never a clock, random numbers or device state. The imported operators throw `INVALID` inside it: use the ones on `ctx`.
- Not on a client: hooks take functions, so they run in the worker.

## Devices

```js
// on a device of yours
const invite = await cero.invite(me) // show it, a QR code or a link
for await (const { data } of cero.watch(me.requests, { admitted: false })) {
  for (const request of data) await cero.accept(me, request) // once the user compared request.id
}

// on the new one: the same identity, no phrase on it
const phone = await cero('./data', spec, { invite, onrequest: (id) => show(id) })
```

| Call                                   | Resolves             | Notes                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cero.invite(me)`                      | the invite, a string | For one device, confirmed by hand, two hours by default: `{ ttl }` sets it. It carries your identity's public key, which the new device checks its link against.                                                                                                                                                                                     |
| `cero.accept(me, request)`             | `undefined`          | Link the device of a `me.requests` row: this device attests its key, and every device of yours replies with the root's keys. `UNKNOWN` for a request already settled.                                                                                                                                                                                |
| `cero.deny(me, request, reason)`       | `undefined`          | Turn it away: its `cero()` rejects with `DENIED`.                                                                                                                                                                                                                                                                                                    |
| `cero.link(me, invite, { onrequest })` | the new `me`         | The same link from an app already open: see [Switch to another identity](identity.md#switch-to-another-identity).                                                                                                                                                                                                                                    |
| `cero.phrase(me)`                      | the phrase           | On the device that created the identity, or recovered it with the phrase. A linked device has none: `INVALID`.                                                                                                                                                                                                                                       |
| `cero.set(me.devices, { id, name })`   | `{ data }`           | Name a device: each of your devices names itself and any other of yours that is not removed. Only `name` changes on another's row; a device of someone else is `REFUSED`.                                                                                                                                                                            |
| `cero.del(me.devices)`                 | `undefined`          | Remove a device: it loses its seat in your root and in every handle. The root, and each handle open on this device where it sat, rotate their keys before this resolves, so what you write next is not its to read. Its key never comes back, not by a claim, a join or a link. It returns only as a new device: a wipe, then a phrase or an invite. |

## Recovery

```js
// spec from build(); phrase: typed on the first-run screen, or null for a new identity
const known = await cero.peek('./data', spec) // before cero() opens the dir
const me = await cero('./data', spec, { phrase: known ? null : phrase })
```

| Call                                   | Resolves                                                                                                                                                          | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cero.restore(me, phrase)`             | the new `me`                                                                                                                                                      | The same identity: `me`, unchanged. Otherwise it opens the phrase's identity beside `me`, with the other options, and recovers it from a device of that identity; once it has opened, it closes `me`, deletes its data (every handle, key and local row on this device) and resolves with the new one. None reachable within `recoveryTimeout`: `TIMEOUT`, and `me` is as it was. `me` closed while it waits: `CLOSED`, its data kept. `REQUIRED` without a phrase, `INVALID` for one that is not BIP-39. The same call on a client. |
| `cero.link(me, invite, { onrequest })` | the new `me`                                                                                                                                                      | Links beside `me`, as `cero()` with `invite` does, and once accepted replaces `me` and its data: this device becomes one of the identity behind it, with no phrase on it. `INVALID_INVITE`, `DENIED`, `TIMEOUT` or a newer `restore`/`link` (`CLOSED`) leave `me` as it was; `me` closed while it waits is `CLOSED` too, its data kept. `onrequest` gets the request's id as it is sent. It waits for the accept as long as the invite lasts, then up to `recoveryTimeout` for its seat. A client makes the same call.               |
| `cero.peek(dir, spec, { storageKey })` | `'ready'` when `dir` holds an identity, `'recovering'` or `'linking'` while a recovery or a link waits for a device of its identity, `null` when it holds nothing | For a launcher choosing between a first-run screen, a waiting one and a normal boot: `cero(dir, spec)` goes on with a waiting recovery or link. Call it before `cero()` opens `dir`. `storageKey` as `cero()` takes it.                                                                                                                                                                                                                                                                                                              |

## Extensions

An extension is `{ name, schema, setup }`, and a bare function is `{ setup }`. `schema` adds refs, or `t.extend` on a builtin, nested by handle type like the app schema; the app's own entries win. A function `(types) => schema` gets the names of the app's handle types first. `setup(me)` runs before the root opens, and an operator it calls waits for the open, so it may write. It may return a function to run on close.

| Where the list goes                                      | What runs                                                                                                                                           |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `build(dir, schema, { extensions: '../extensions.js' })` | A module path, relative to `dir`, exporting `extensions`. The schema folds in and the spec imports the module, so every process runs the same list. |
| `build(dir, schema, { extensions: [list] })`             | Folds the schema and records the list's names. Pass the same list to `cero(dir, spec, { extensions })`: without one, `cero()` throws `INVALID`.     |
| `build(dir, schema, { extensions: [] })`                 | None, at build and at open.                                                                                                                         |
| neither                                                  | profileSync and handleSync.                                                                                                                         |

## @cero-base/cero/build

```js
import { build } from '@cero-base/cero/build'
import { schema } from './schema.js' // your cero.schema({ ... })

await build('./spec', schema, { extensions: '../extensions.js' })
```

`build(specDir, schema, { ns, extensions })` compiles a schema into `specDir` and writes an `index.js` there exporting `spec` and `meta`. `schema` is a `cero.schema(...)` or its plain object; `ns` prefixes the schema ids, `'cero'` by default. It throws `INVALID` on a builtin name (`status` anywhere, `nearby` or `topics` at the root), on `t.extend` of anything but a builtin, and on a redeclared base field. Run it again after every schema change.

## @cero-base/cero/server

```js
import { serve } from '@cero-base/cero/server'

// ipc: the worker's end of the pipe to the UI; spec from build()
const server = await serve(ipc, spec, { storage: './data', name: 'laptop' })
```

`serve(ipc, spec, opts)` resolves a ready `Server` that bridges a framed duplex to a Cero instance. `opts.storage` is the data dir (`REQUIRED`); every other option goes to `cero()`. A `storage` that holds an identity, or a recovery or a link still waiting, opens at once, and a client's connect waits for it; an open that fails there reaches `onerror`, and the next connect opens it again. A new one opens as the first client says. The worker's `onerror` gets background errors only while no client is connected; otherwise each client gets them. `Server` is exported too.

## @cero-base/cero/client

```js
import { cero } from '@cero-base/cero/client'

// ipc: the UI's end of the pipe to the worker; spec from build()
const me = await cero(ipc, spec, { onerror: (err) => console.error(err.code) })
```

`cero(ipc, spec, { onerror, webrtc })`, also `cero.connect`, resolves a client root with the same refs as `me`, so app code runs on either side. `webrtc` is what a line's media runs on in the UI, `require('react-native-webrtc')` on a phone; a window passes none and its own is used. On a new store, `cero(ipc, spec, opts)` takes what `cero(dir, spec, opts)` takes for a new device: `phrase` recovers, `invite` with `onrequest` links, neither creates. The facade carries every operator but `before`, `after` and `tx`, plus `t`, `schema`, `connect` and `restore(me, phrase)`. The operators are named exports too, with `Client`.

- A client root has `id`, `device`, its refs and `local`. A handle has `id`, `type`, `name` and its refs. A line has `id`, `signal` and its refs. Its media runs in the UI: a `MediaStream` never crosses to the worker, and `share`, `unshare`, `mute` and `unmute` act on the UI's tracks at once.
- `before`, `after`, `tx`, `peek` and `inbox` stay in the worker. `status`, `nearby`, `requests` and `cero.phrase(me)` read as in process.
- Every other verb runs in the worker as the same operator, on the context it is given: the same result, the same refusal. The worker runs only the operators, so nothing else on a context is reachable from the UI.
- An error crosses with its `code` and `message`, and a denied join with its `reason`: match `err.code`, `err.rule` stays in the worker. The worker's background errors reach `onerror` with `code`, `message`, `stack` and `reason`.
- Opening or joining a handle from inside a handle is `UNSUPPORTED`.

## @cero-base/cero/extensions

```js
import { cero, profileSync, handleSync, pulse } from '@cero-base/cero/extensions'
```

A light `cero` facade, `t`, `schema` and the 30 operators without the runtime, for an extension module or your own [operators](operators.md): the spec bundles them into the UI. The operators are named exports too, with `bundled`, the default two, and `extensionsOf(spec, list)`, the list a spec runs.

| Extension                 | Declares                                                                  | Does                                                                                                                                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profileSync({ fields })` | a root `profile` single, `{ name, ...fields }`, and `fields` on `members` | Mirrors your `profile` onto your member row in every handle you are in, on open and on every change; a change reaches the handles closed on this device in the background, the most recently used first.                         |
| `handleSync({ fields })`  | `fields` on `handles`                                                     | Mirrors a handle's own `profile` onto its row in `me.handles`, and writes a new handle's name into it. The handle type must declare its own `profile` single with `name` and the `fields`.                                       |
| `calls({ types })`        | `calls`, `participants` and their actions, `me.local.rings`               | Calls in every handle type, or the `types` named: `cero.dial`, `cero.mute`, `cero.unmute`, `cero.share`, `cero.unshare`, `cero.end`, `cero.close` on a line, `cero.deny` on a ring. Never bundled: name it. See [Calls](#calls). |
| `pulse(key)`              | `local.pulses`, `{ heard }` by handle id, with its own fields             | Tells the service at `key` of the device's writes, and wakes a handle closed here so it syncs as another device writes in it. See [Network](network.md#bring-closed-handles-up-to-date).                                         |

`fields` defaults to `{ avatar: t.string }` in both. A `t.file` field is copied with its file into the handle or `handles` row it lands on, and resolves there: `profileSync({ fields: { avatar: t.file } })`.

## @cero-base/cero/push

```js
import { push, receive } from '@cero-base/cero/push'
import { firebase } from '@cero-base/cero/push/firebase'
```

The three parts of a push, in the order they are written:

```js
// the schema: which refs notify
const schema = cero.schema({
  room: { messages: t.collection({ text: t.string }, { push: true }) }
})

// the app: the platform's messaging service
const me = await connect(ipc, spec, { push: firebase(messaging()) })

// worklets/push.js: the show handler says what a notification reads
export default push(spec, ({ name, ref, row }) => {
  if (ref !== 'messages') return
  return { title: name, body: row?.text ?? 'New message' }
})
```

| Export                                        | What it is                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `push(spec, show)`                            | The bare-kit push worker, a module's default export: verifies each push the OS hands it and, for one about new data, answers with what the show handler returns, the notification `{ title, body }`, or `{}` for none. The push carries `payload`; the app's notification extension adds `storage`, the directory `cero()` opened, and `storageKey` when the store is encrypted. Without a handler it throws `INVALID`. |
| `receive(dir, spec, payload, { storageKey })` | What `cero.receive` does, from the storage of an app that is not running, opened read-only. `storageKey` as `cero()` took it.                                                                                                                                                                                                                                                                                           |
| `firebase(messaging)`                         | `@react-native-firebase/messaging` as the messaging service for `connect`'s `push`: pass `messaging()`. It hands over the pushes the app receives in front; the push worker answers the rest. A messaging service is any `{ subscribe(topic), unsubscribe(topic), on('push', fn) }`.                                                                                                                                    |

See [Push while the app is dead](network.md#push-while-the-app-is-dead).

## Schema types

```js
import { cero, t } from '@cero-base/cero'

export const schema = cero.schema({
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
})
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
| `schema(defs)`               | Wraps the definitions for `build`.                                                                                                                                                                |

A plain object is a handle type: `room` above gives `me.room`. Handle types nest one level. The `local` block is device-only.

## Next

- [Errors](errors.md): every code these calls throw, and what to do.
- [Data](data.md): the operators at work.
- [Core primitives](core.md): the layer underneath.
