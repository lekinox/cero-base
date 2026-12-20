# Core primitives

[Docs](README.md) · Previous: [Errors](errors.md)

Build apps with [Cero](quickstart.md). Import Core, the blocks Cero is built from, when a tool,
service or protocol test needs one on its own.

| Task                                   | Primitives                                    |
| -------------------------------------- | --------------------------------------------- |
| Sign data and connect devices          | [Identity](#identity) and [Network](#network) |
| Store shared data and admit members    | [Database](#database) and [Pairing](#pairing) |
| Send messages or verify notifications  | [Mailbox](#mailbox) and [Push](#push)         |
| Store device data or serve files       | [Storage](#storage) and [Blobs](#blobs)       |
| Connect call participants or processes | [Call](#call) and [RPC](#rpc)                 |

```js
import { Identity, Network, Database, Mailbox, Pairing, Storage, Blobs } from '@cero-base/core'
import { RPCServer, RPCClient } from '@cero-base/core/rpc'
```

## Create, ready, close

Every primitive works the same way:

1. Create it with one options object, naming the primitives it needs: `new Mailbox({ network })`.
2. `await x.ready()` before you use it.
3. `await x.close()` when you are done.

```js
const network = new Network({ store })
try {
  await network.ready()
  // Use the network here.
} finally {
  await network.close()
}
```

An `Identity` needs no `close()`, and [Push](#push) is plain functions. Errors carry a `code`, such
as `REQUIRED` or `INVALID`.

## Identity

An identity is one user across all their devices. Each device signs with its own key, which the
identity vouches for once. From a message and its **proof**, that chain of signatures, anyone can
check which user and which device signed it.

```js
import b4a from 'b4a'
import { Identity } from '@cero-base/core'

const identity = new Identity() // 12 words; { words: 24 } for 24
await identity.ready()
const phrase = identity.toPhrase() // show it once, the user writes it down
const same = new Identity({ seed: Identity.toSeed(phrase) }) // another device: same id, its own key
await same.ready()

const message = b4a.from('hi')
const proof = identity.sign(message)
Identity.verify(proof, message, same.publicKey) // { identity, device }
```

Read its fields after `ready()`: before it, all but `device` and `seed` may be `null`. None changes after.

| Constructor                                                       | Gives                                                  |
| ----------------------------------------------------------------- | ------------------------------------------------------ |
| `new Identity({ seed, words, device })`                           | A new identity, or the one a recovery `seed` restores. |
| `new Identity({ publicKey, encryptionKey, device, proof, seed })` | The identity as a stored or linked device holds it.    |
| `new Identity({ device, bare: true })`                            | A device with no identity yet.                         |

A `seed` is 16 or 32 bytes. Without one, `words` sizes the new phrase: 12 (default) or 24. Each
form makes a fresh `device` key pair unless you pass one. The second throws `INVALID` unless `proof`
chains `device` to `publicKey`. A bare device signs as itself until an identity links it.

| Member                                                      | Does                                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------ |
| `id`, `publicKey`                                           | The identity's public key, as z32 text and as bytes.                     |
| `seed`, `encryptionKey`                                     | The recovery secret, `null` on a linked device; a key derived from it.   |
| `topic`, `device`, `proof`                                  | The 32-byte topic its devices meet on; this device's key pair and proof. |
| `identity.toPhrase()`                                       | The recovery phrase. `INVALID` on a linked device.                       |
| `Identity.toSeed(phrase)`, `Identity.toPhrase(seed)`        | Phrase to seed and back. `INVALID` for a phrase that is not BIP-39.      |
| `identity.sign(data)`                                       | A proof over `data`, signed by this device.                              |
| `Identity.verify(proof, data, publicKey)`                   | `{ identity, device }` that signed, or `null`.                           |
| `identity.link(publicKey)`                                  | A proof that adds a new device to this identity.                         |
| `Identity.chain(proof)`                                     | The keys a proof passes through, identity first. Empty for a non-proof.  |
| `Identity.seal(publicKey, message)`, `identity.unseal(box)` | A box only that device opens; its bytes, or `null`.                      |
| `Identity.randomKeyPair()`                                  | A fresh `{ publicKey, secretKey, id }`, for a device or a writer.        |
| `Identity.randomBytes(n)`                                   | `n` random bytes, 32 by default.                                         |

`Identity.verify` checks the chain alone when `data` is `null`, and accepts any identity without
`publicKey`. `JSON.stringify` shows only `id`. The identity's secret key signs a device's first
proof and is never kept, so a stolen device exposes only itself.

## Network

A network finds devices and keeps connections to them, using
[Hyperjoin](https://github.com/holepunchto/hyperjoin) plus a wakeup channel that tells peers a
database has news. Devices that join the same **topic**, a 32-byte name, find each other on the DHT,
a public lookup network: each one announces the topic and looks up who else did. Every connection
syncs the network's Corestore, the device's store of **cores** (append-only logs).

```js
import { Network } from '@cero-base/core'

// store: a Corestore; topic: 32 bytes; core: a core in the store
const net = new Network({ store, channel: 'my-app' })
await net.ready()
const discovery = net.join(topic) // pinned: announce and look up now
await net.flush({ timeout: 2000 }) // wait for the DHT, 2 s at most
net.attach(core) // keep it on the mirrors too
```

| Option         | Meaning                                                                          |
| -------------- | -------------------------------------------------------------------------------- |
| `store`        | A Corestore. `REQUIRED`.                                                         |
| `channel`      | A label. Only peers on the same channel meet.                                    |
| `mirrors`      | Keys of mirrors, servers that keep attached cores while you are offline.         |
| `relayThrough` | Keys of relays, servers that forward traffic when a direct connection fails.     |
| `bootstrap`    | DHT nodes to start from, `[{ host, port }]`.                                     |
| `firewall`     | `(remotePublicKey, payload) => boolean`. Return `true` to refuse the connection. |
| `presence`     | The discovery budget. See [Control discovery](#control-discovery).               |
| `onerror`      | Receives background errors. Logs to the console by default.                      |

Keys are strings or bytes.

| Member                                | Does                                                                                   |
| ------------------------------------- | -------------------------------------------------------------------------------------- |
| `net.join(topic, { pin })`            | A `Discovery`. Pinned by default; `{ pin: false }` leaves it to topic rotation.        |
| `net.state(topic)`                    | `'pinned'`, `'autostarted'`, `'discovering'`, `'inactive'`, or `null` when not joined. |
| `net.flush({ timeout })`              | Wait for pending announces, lookups and dials, 500 ms at most by default.              |
| `net.attach(core, { priority })`      | Keep a core or a database on the mirrors while its writers are offline.                |
| `net.mirrorsFor(key)`                 | The two configured mirrors closest to `key`, or all of them if fewer.                  |
| `net.replicates(store)`               | Whether `store` is this network's store or a session of it.                            |
| `net.suspend()`, `net.resume()`       | Drop the connections and keep the state; reconnect.                                    |
| `net.inject(stream, { isInitiator })` | Add a connection you made, such as a Bluetooth link. Returns it encrypted.             |
| `net.peering()`                       | The mirror client, created on first use.                                               |
| `net.closePeering()`                  | Stop mirroring. Call it before the databases close.                                    |
| `'connection'` event                  | `(stream, info)` for each connection.                                                  |

In rotation, an `'autostarted'` topic holds a slot and a `'discovering'` one runs a single lookup.
A room and its push notifications share a `mirrorsFor` pick, and so do an address and the mail sent
to it. A full mirror deletes the lowest `priority` first: 0 for a core and 1 for a database by
default, and Cero gives the identity's own cores 2. A mirror drops an attached core once that core
closes. On a raw stream, `isInitiator` picks the side that starts the encryption handshake.
`peering()` throws `CLOSED` after `closePeering()`.

It also has `replicator` (the live Hyperjoin replicator), `dht`, `peers`, `connections`,
`suspended`, `wakeup` and `presence`.

### Control discovery

Topic rotation keeps a device in many rooms light: only a few topics announce at once.

```js
const presence = { active: 8, idle: 30000, known: 8, connections: 40 }
const net = new Network({ store, presence })
await net.ready()
```

These are the defaults. `active` is the number of rotation slots, beside pinned topics. `idle` is
how many milliseconds a topic keeps its slot after its last use. `known` is how many peers a
database remembers and dials directly, `0` for none. `connections` caps open connections, and a
device over the limit retries later.

Repeated joins share one session per topic. Any pinned join keeps the session pinned.
`channelTopic(topic, channel)` gives the actual topic on the network.

| On `discovery`                | Effect                                            |
| ----------------------------- | ------------------------------------------------- |
| `state`, `active`             | Check the topic's current state and activity.     |
| `activate()` / `deactivate()` | Pin and look up immediately, or unpin.            |
| `touch()` / `release()`       | Prioritize until the idle timeout, or rank last.  |
| `know(keys)`                  | Dial known devices by network key while active.   |
| `flush()`                     | Wait for the current query with no timeout.       |
| `destroy()`                   | Release this join. The last one ends the session. |

<details>
<summary>Retries and topic rotation</summary>

- Peers joining together connect immediately. A silent peer has three seconds to answer. Redials back off to ten minutes.
- Resume and network changes restart active queries. A network change also announces the new address. Failed queries retry after 1, 5 and 20 seconds, then every minute.
- Rotation runs on join, pin, touch and every five seconds. The most recently used topics fill the `active` slots. A slot can rotate after `idle` milliseconds.

</details>

## Database

A database is shared data that many devices write, each to its own **writer** core. Every device
**applies** all writers' changes in the same order to build the **view**, its current tables,
checking permissions, running hooks and managing membership as it goes.

Its log is an Autobee, a multi-writer log on cores. Several databases can share one network.

```js
import HypercoreStorage from 'hypercore-storage'
import Corestore from 'corestore'
import { Identity, Network, Database } from '@cero-base/core'
import { spec } from './spec/index.js' // from build(), with a room type holding messages

const store = new Corestore(new HypercoreStorage('./data'), { manifestVersion: 2 })
const identity = new Identity()
await identity.ready()
const network = new Network({ store })
const db = new Database({
  store,
  identity,
  network,
  spec: spec.handles.room,
  encryptionKey: Identity.randomBytes(32) // the room's own key: a join hands it out
})
await db.ready()
await db.bootstrap({ name: 'laptop' }) // this device writes first, as owner

db.before('put', (ctx) => {
  if (ctx.name === 'messages' && !ctx.row.text) return false
})
await db.put('messages', { text: 'hi' })
const { data } = await db.get('messages', { limit: 10, reverse: true })
```

`spec` is one scope of a [Cero build](schema.md): the built `spec` for the root database,
`spec.handles.<type>` for a [handle](handles.md) such as a room. Its tables, called **refs**, are
collections of rows or singles holding one.

| Option          | Meaning                                                                     |
| --------------- | --------------------------------------------------------------------------- |
| `store`         | A Corestore. With a `network`, its store or a session of it. `REQUIRED`.    |
| `identity`      | Who writes. Its device key signs writer admissions. `REQUIRED`.             |
| `spec`          | The scope above. `INVALID` without `database` and `dispatch`.               |
| `encryptionKey` | Its own key, never the identity's, since joins hand it out. `REQUIRED`.     |
| `network`       | Syncs it. Without one, it stays on the device.                              |
| `key`           | Opens an existing database. Without it, a new one.                          |
| `epochs`        | The keys it rotated to, as a join delivers them.                            |
| `keyPair`       | This device's writer key pair, fresh by default. Never the device key pair. |
| `namespace`     | The Corestore namespace, `'cero'`.                                          |
| `pinned`        | Always announce and look up, outside the presence budget.                   |
| `root`          | Marks the identity's own database.                                          |
| `push`          | Notify the mirrors after local writes. Off by default.                      |
| `parent`        | A database whose version this one follows.                                  |
| `onerror`       | Ops skipped or refused at apply, and the log's own errors.                  |

- `root`: when a user's device is removed, devices linked through it stay in the root database
  while still admitted there, and in a handle once another device of the identity reports them.
- `push`: after a local write to a ref [marked `push`](network.md#2-choose-which-writes-notify), it
  notifies the mirrors, naming the ref. One notification is in flight at a time, plus one more for the latest block.
- `parent`: when the root is [behind](#database-versions), so is a handle that names it.

| Method                                               | Does                                                                                          |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `put(name, row)`                                     | Insert a row, or overwrite one by id. Returns `{ data }`.                                     |
| `set(name, row, { upsert })`                         | Merge into a row. `{ data }`, or `null` when `{ upsert: false }` finds none.                  |
| `get(name, idOrQuery)`                               | `{ data }`, or `{ data, total, size }` for a query.                                           |
| `del(name, id)`                                      | Delete by id, or clear a single.                                                              |
| `watch(name, query)`                                 | A stream of current `get` results.                                                            |
| `changes(name, query)`                               | A stream of `{ changes, reset }`, the `{ prev, next }` rows since the last item.              |
| `since(name, mark)`                                  | `{ changes, reset, settle }`: rows changed since you last settled under `mark`.               |
| `call(name, data)`                                   | Run an action.                                                                                |
| `tx(fn)`                                             | Writes through the handle `fn` receives land in one atomic append.                            |
| `before(op, fn)`, `after(op, fn)`                    | Add a hook. Each returns a function that removes it.                                          |
| `rotate()`                                           | A new key, or **epoch**, sealed to every device. Returns `{ epoch }`.                         |
| `bootstrap({ name, isMobile, recovering, timeout })` | Make this device the first owner, or recover it. See [Register a device](#register-a-device). |
| `claim({ timeout, own })`                            | Claim membership for this device.                                                             |
| `whenWritable({ timeout })`                          | Resolves once this device can write.                                                          |
| `learn(epochs)`                                      | Keep keys handed over after the open.                                                         |
| `removeWriter(publicKey)`                            | Remove a device, by its writer's public key.                                                  |
| `setActive(on)`                                      | Rank it as just used in topic rotation, or last.                                              |

`put` stamps `id`, `createdAt` and `updatedAt`, ignoring yours, and an overwrite keeps `createdAt`.
Singles take `set`. A slow `watch` reader may get one result for several changes. `since` resumes a
follower after a restart: call `settle()` once you have handled the changes. With no saved point,
`reset` is `true` and `changes` holds every row. One caller per mark.

Hooks run on every device as each write applies, on `'put'`, `'set'`, `'del'` or an action's name,
for every ref including built-ins, so check `ctx.name`. Returning `false` from a `before` hook
refuses the write. An action is a write its `after` hooks carry out, and `call` throws `INVALID`
without one. Other writes can land during a `tx` callback.

`claim` and `whenWritable` throw `TIMEOUT` after 30 seconds; `timeout: 0` waits for good. `claim`
throws `DENIED` when a promise of admission was withdrawn, and `own: true` skips promises made to the
identity's other devices. `rotate` throws `INVALID` inside `tx`. `learn` keeps an epoch once its
announcement has applied and the key matches its commitment.

It also has `key`, `discoveryKey`, `writerKey`, `writable`, `encryptionKey`, `address` (where joins
are sealed to), `keyPair`, `length`, `view`, `behind`, `pushing` and `known` (the network keys of
the devices it last synced with, newest first). It emits:

| Event                    | Carries                                                          |
| ------------------------ | ---------------------------------------------------------------- |
| `update`                 | A `Set` of the ref names a batch changed, or `'*'` for any.      |
| `apply`                  | `{ op, name, row, writerKey, seq, length }` for each applied op. |
| `writable`, `unwritable` | This device gained or lost write access.                         |
| `epoch`                  | It learned a key, from another device or its own rotation.       |
| `behind`                 | The database's version, once it passes this build's contract.    |

A batch that changes no row emits no `update`. `apply` fires for local and synced ops, and an op
applied again after a reorder carries the same `length`. `writable` fires once the view holds this
device's admission, so a read then sees this device's row.

### Database versions

New databases start at `spec.meta.target`. An owner or admin upgrades an older database
on open or in the first write batch. Versions only increase.

- **`UNSUPPORTED`** means the database version lacks a field or operation. Each operation replays at its original version.
- **`BEHIND`** means the database passed this build's `spec.meta.version`. Check `db.behind` and update. This build applies newer operations only after the update. Until then, only leaving is allowed.

### Register a device

| Device                                     | Action                                                                           |
| ------------------------------------------ | -------------------------------------------------------------------------------- |
| First device on a new database             | `await db.bootstrap({ name })` creates the owner.                                |
| Recovering another device of your identity | `await db.bootstrap({ recovering: true })` claims access and records the device. |
| Invited member or new device of a member   | [Open with the keys](#join-and-claim-membership), then call `await db.claim()`.  |

Only the first batch adds an owner directly. Each later device signs for its own writer.
A claim waits for membership or a [promise of admission](#admission) and retries if that record
changes. Readers claim membership without write access.

### Rotate keys

`await db.rotate()` encrypts the new key for each device. A removal by an authorized
device includes a rotation for the remaining devices. Other local writes wait for both
operations. Rotations run one at a time.

A device with removal permission also rotates when the device list changes.
New devices use the [epochs delivered during pairing](how-it-works.md).

### Confirming delivery

`await db.waitHeld()` waits for a peer or mirror to store this writer's blocks.
The peer may still be applying them. For example, a leaving device can close a room while
the host's view still lists the member. Watch the host's members to observe the change.

`await db.waitHeld({ applied: true, timeout: 30000 })` waits for a write from another
admitted device that includes those blocks in its history. It returns `false` on timeout.

### Editing a row twice

Inside `db.tx`, partial edits through the same handle build on earlier writes in call order.
Given a message with `text`, `status` and an attachment, the second edit keeps the new text and the existing attachment.
A rejected callback discards the batch. Reads through `db.get` see committed rows.

```js
await db.tx(async (tx) => {
  await tx.set('messages', { id, text: 'Edited' })
  await tx.set('messages', { id, status: 1 })
})
```

## Mailbox

A mailbox sends small encrypted messages to an address, even while the receiver is offline. Share
the 32-byte address. Keep its secret private. Messages travel directly between connected devices or
wait on a shared mirror. Sign the message if the receiver needs to verify who sent it.

```js
import b4a from 'b4a'
import { Identity, Mailbox } from '@cero-base/core'

// network: a Network, as above
const mailbox = new Mailbox({ network, onerror: console.error })
await mailbox.ready()

const secret = Identity.randomBytes(32) // yours to keep: whoever holds it receives
const address = Mailbox.getAddress(secret) // share this
const pair = Mailbox.keyPair(secret) // { publicKey, secretKey }: open what was encrypted to the address

const inbox = mailbox.receive(secret, (message) => {
  console.log(b4a.toString(message))
})

await mailbox.send(address, b4a.from('hi'))

await inbox.close() // stop receiving
```

If a UI only needs to derive the address or open a sealed message, import
`{ keyPair }` from `@cero-base/core/mailbox/keys`. It returns the same pair as
`Mailbox.keyPair(secret)` without loading Hypercore or its native storage bindings.
Keep the secret and secret key private.

### Delivery and retries

```js
const mailbox = new Mailbox({ network, inbox, outbox, onerror })
const inboxHandle = mailbox.receive(secret, onmessage, { timeout: 30000, keep: false })
await mailbox.send(address, message, { keep: false })
```

Supply `inbox` and `outbox` stores with `list`, `get`, `put` and `del` to survive restarts.
The outbox stores sealed messages until a device or mirror accepts them. The inbox tracks
the core each message came in. Make `onmessage` safe to run twice.

| `onmessage` result | What happens                                                                   |
| ------------------ | ------------------------------------------------------------------------------ |
| Resolves           | Marks the message handled for 30 days. A mirror can deliver it again later.    |
| Returns `false`    | Discards the message locally, like a message that cannot be decrypted.         |
| Throws             | Calls `onerror` and keeps the message for retry.                               |
| Takes too long     | Frees one of 16 reading slots after `timeout`. The message stays in the inbox. |

<details>
<summary>Storage limits and cleanup</summary>

- The receive timeout also limits how long an announced message can take to arrive.
- `send` uses the network's `mirrorsFor(address)` unless you pass `{ mirrors }`, and the owner's inbox asks the same pick. Give every device of an app the same mirrors, so both sides pick the same two for offline delivery. A mirror returns only the newest 32 waiting messages per address.
- On startup, the outbox drops undelivered messages older than 30 days and erases their cores. Preserve `createdAt` in a custom store to enforce this limit.
- Each end keeps a copy by default. `keep: false` erases the sender's copy after delivery or the receiver's after handling. Mirrors keep their copies.
- If the inbox closes during cleanup, erasure resumes on startup. An interrupted read is retried on startup and the local copy stays regardless of `keep`.

</details>

## Pairing

Pairing admits new members and devices to a database. Using Cero?
[Share a handle](handles.md#invite-someone) in two calls.

```js
// On the member's device
const invite = await cero.invite(room)

// On the other device
const joined = await cero.open(me.room, { invite })
```

With Core, each device needs its own [identity](#identity), [network](#network) and
[mailbox](#mailbox). If the devices come online at different times, configure the same
[mirrors](network.md#sync-through-a-mirror) on both.

### Create an invite

On the member's device, use the open [database](#database). Share the returned string privately.
Keep `pairing` open to answer joins. Close it with `await pairing.close()` when done.

```js
import { Pairing } from '@cero-base/core'

const pairing = new Pairing({ mailbox, db })
await pairing.ready()
const invite = await pairing.invite({ role: 'member', ttl: '1h' })
```

`ttl` accepts milliseconds or a duration. Reusable invites grant at most `member`.

### Join and claim membership

On the other device, `Pairing.join` resolves with the keys once a member answers. Open the database
with the **same store and writer** that sent the join.

```js
import { Database, Pairing } from '@cero-base/core'

const roomSpec = spec.handles.room
const keys = await Pairing.join(mailbox, invite, { identity, spec: roomSpec })
const db = new Database({
  store: network.store,
  network,
  identity,
  spec: roomSpec,
  key: keys.key,
  encryptionKey: keys.encryptionKey,
  epochs: keys.epochs,
  keyPair: keys.writer
})
await db.ready()
await db.claim()
```

`claim()` completes membership for readers too. Only roles with write access become writable.

### Accepting or rejecting a join

Invites work automatically by default. To review each join, create the invite with `confirm: true`.
Each join then waits as a row in `requests`. Here `approve` asks the user for a decision.

```js
import { STATUS } from '@cero-base/core/utils'

const invite = await pairing.invite({ confirm: true })
for await (const { data } of db.watch('requests', { status: STATUS.ASKING })) {
  for (const request of data) {
    if (await approve(request)) await pairing.accept(request.id)
    else await pairing.deny(request.id, 'Not now')
  }
}
```

Requests survive restarts. The first answer wins across devices.

| Task                                 | Core call                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------- |
| Grant a lower role                   | `await pairing.accept(request.id, { role: 'reader' })`                    |
| Link your own device                 | `await pairing.accept(request.id, { proof: identity.link(request.key) })` |
| Revoke a code and deny pending joins | `await pairing.revoke(invite)`                                            |
| Identify the target database         | `Invite.parse(invite).discoveryKey`                                       |

### Resume or cancel a join

Generate a writer once with `Identity.randomKeyPair()` and save it privately. Reuse it after a restart.
An async `keep` callback can persist the keys or denial before the mailbox releases the reply.

```js
const result = await Pairing.join(mailbox, invite, { identity, spec: roomSpec, writer, keep })
```

To withdraw a pending request, use `await Pairing.cancel(mailbox, invite, { spec: roomSpec, writer })`.
It waits for a peer or mirror to store the cancellation. Repeating it is safe. An admitted member stays in.

| Result                   | What to do                                                                |
| ------------------------ | ------------------------------------------------------------------------- |
| `TIMEOUT`                | Retry with the same writer.                                               |
| `CLOSED`                 | Check the abort signal or reopen the mailbox.                             |
| `DENIED`                 | Read `err.reason`: a member's reason, or `revoked`, `spent` or `removed`. |
| `EXPIRED`                | Ask for a new invite.                                                     |
| `BEHIND`                 | Update the app before joining.                                            |
| `UNKNOWN` when answering | Refresh the pending list. Another device may have answered.               |

A join times out after 30 seconds by default. `timeout: 0` waits until the invite expires, or for
good when it never expires.

<details>
<summary>How Core verifies a join and delivers keys</summary>

#### The invite

| Field             | Purpose                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `key`, `address`  | Identify the database and the address that receives the encrypted join.                                                  |
| `seed`            | Signs the writer key. The database stores the public invite ID, never the seed.                                          |
| `link`            | Ensures the invite record applies before the join, even if created offline.                                              |
| `stamp`           | Sets the database version required to write the join. Older clients can reject unfamiliar invites with `INVALID_INVITE`. |
| `expires`, `data` | Set the deadline and optional app payload.                                                                               |

The record also stores the role, expiry, reuse and confirmation rules. For a dedicated invite
address it holds the address secret. Otherwise the address comes from the database encryption key.

#### Admission

1. The writer's first block contains the encrypted join. The invite signs the writer. The joiner signs the invite, writer and reply address.
2. Peers and mirrors announce the writer. Members check both signatures and reject identities removed since the invite was issued.
3. Approval spends a single-use invite. A dedicated address creates a **promise**: a row in `requests` with `STATUS.ADMITTED` that admits the joiner once one of their devices claims it. A database address admits the member and device immediately.

#### Delivery and cleanup

- Members with invite permission and a current app version send keys directly and through mirrors. They resume pending deliveries when reconnected.
- For immediate admission, the first read settles delivery. For a promise, any device of that identity with the keys can claim. A member with invite permission clears the promise after the claim.
- A dedicated address authenticates keys and denials with the invite secret and reply address. Core ignores invalid replies. Pending devices also receive key rotations while the invite is valid.
- A member with removal permission can deny an outstanding promise. Revocation also withdraws it unless the join spent that invite. Both `join` and `claim` report `DENIED`.
- Removing a device cancels requests that depend on its key, including proof chains. Removed keys stay blocked.
- A member with removal permission clears pending joins at expiry or after 30 days, whichever comes first. An in-progress `keep` can still finish after expiry. If it fails then, the join expires.
- An unknown invite gets no reply. For spent or revoked invites, only the newest join gets a refusal. The same limit applies per removed identity on a live invite.

#### Roles and device proofs

An invalid rank or one above the invite returns `INVALID`. Granting more than your own rank
returns `REFUSED`. Revocation requires removal permission and accepts a code or invite ID.

For a linked device, start with `new Identity({ device, bare: true })`. Core checks that the proof
chain ends at the requesting device under the approving identity. The reply includes the proof
for `new Identity({ publicKey, encryptionKey, device, proof })`.

</details>

## Push

Push verifies a push notification on the receiving device. A mirror builds it, a proof of one block
of a writer's core encrypted with the database key, and the phone platform delivers it. The device
checks it against its own storage, so it holds only for a writer the device already stores and the
handle lists in `writers`, the keys that may write now.

```js
import { topic, verify, decrypt } from '@cero-base/core/push'

const id = topic(payload) // the database's topic (its discovery key) in hex, or null
// storage: the Corestore's `store.storage`, live or opened read-only; handles: [{ id, key, writers }]
const hit = await verify(storage, payload, handles) // { id, key, length, newer, ref, block } or null
const op = await decrypt(storage, hit, { encryptionKey, epochs }) // the op's bytes, or null
```

Treat `topic(payload)` as a hint until `verify` succeeds.

| Field on `hit` | Meaning                                           |
| -------------- | ------------------------------------------------- |
| `newer`        | The proved `length` exceeds the local copy.       |
| `ref`          | The ref the sender wrote to.                      |
| `block`        | The written block, if it fit in the notification. |

`decrypt` returns operation bytes for the spec's dispatcher. A missing block, unknown
rotation epoch or wrong key returns `null`. Pass the epochs from `keyring.all()`.

Open the database with `push: true` to notify mirrors after local writes to refs marked `push`.

## Call

A `Call` carries a call's media. It connects to each device by its call key on the network's DHT,
and over each connection opens a UDP port on `127.0.0.1` for the app's WebRTC to send to and hear
from. Devices that cannot connect directly go through a network relay, with no STUN or TURN. Media
travels encrypted, as datagrams that may drop and never wait behind other media. Signals travel in
order, and so do speaking levels, a small number each device sends when it changes.

```js
import { Call } from '@cero-base/core/call'

// network: a ready Network; keyPair: this device's call key pair; keys: the call keys of the others
const call = new Call({
  dht: network.dht,
  keyPair,
  id: 'the call id',
  relayThrough: network.relayThrough
})
await call.ready()
call.set(keys)
call.on('peer', (key, port) => {}) // send that device's media to 127.0.0.1:port; its media comes back to the local port that sent last
call.on('signal', (key, { type, sdp }) => {}) // a WebRTC description from that device
call.signal(keys[0], { type: 'offer', sdp: '' })
call.on('level', (key, level) => {}) // how loud that device says it speaks
call.level(2)
await call.close()
```

| Member                                         | Does                                                                   |
| ---------------------------------------------- | ---------------------------------------------------------------------- |
| `new Call({ dht, keyPair, id, relayThrough })` | Create the call. `dht`, `keyPair` and `id` are `REQUIRED`.             |
| `call.set(keys)`                               | The devices to hold, by call key. Missing ones close.                  |
| `call.peers`                                   | A `Map` from each device's key, in hex, to its local port.             |
| `call.connections`                             | A `Map` from each device's key, in hex, to its open connection.        |
| `call.signal(key, { type, sdp })`              | Send an `'offer'` or `'answer'`, in order, 64 KiB at most.             |
| `call.level(level)`                            | Tell every device how loud this one speaks.                            |
| `call.suspend()`, `call.resume()`              | Close every connection and keep the keys; dial them all again at once. |
| `'peer'` event                                 | `(key, port)` when a device's port opens or changes.                   |
| `'peer-close'` event                           | `(key)` once no connection to the device is left, open or opening.     |
| `'signal'` event                               | `(key, { type, sdp })` from a device.                                  |
| `'level'` event                                | `(key, level)` from a device.                                          |

`keyPair` is this device's call key pair, known to the others by its public key. `id`, a string or
bytes, names the call on every device. `set` takes string or byte keys, dials new ones as the call
opens and skips its own. `signal` waits while the newest connection opens and is dropped when there
is none; any other `type` throws `INVALID`. `level` also reaches devices that connect later. If you
call `suspend` and `resume` together, the last call wins.

A reconnect fires `'peer'` with a new port, and a listener added later hears about ports already
open. A connection still opening holds back `'peer-close'`, at most for the dial's own timeouts plus
the 3 s the hello has.

Only listed device keys can connect. Close the first `Call` before reusing its key pair
on the same DHT.

<details>
<summary>Connections, relays and media ports</summary>

| Event             | Behavior                                                                                                                                            |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Both sides dial   | Keep the newer connection. A connection carrying packets stays in place.                                                                            |
| Silent peer       | Send a keepalive every second. Drop after three seconds without a packet or initial hello.                                                          |
| Disconnect        | Retry after 0.5 s, 1 s, then every 2 s with up to 250 ms of jitter. Five seconds of traffic resets the delay. A network change retries immediately. |
| Direct dial fails | Try a relay after three failures, eight seconds disconnected or a holepunch error. Use one immediately behind a randomizing NAT.                    |
| Waiting for media | Buffer the newest 32 signals and 64 datagrams. Keep up to 64 inbound datagrams until the app sends.                                                 |
| Invalid signal    | An unknown type or more than 64 KiB closes the bridge.                                                                                              |

A bridge is one call's port over one connection. It accepts datagrams only from this host, and
sends incoming media to the local port that last sent to it.

#### Lower-level exports

- `new Peers({ dht, keyPair, relayThrough })` manages connections with `add`, `remove`, `set`, `keys`, `connections`, `connecting`, `suspend` and `resume`. Events are `connection`, `disconnection` and `gone`.
- `new Bridge({ stream, id, udx })` creates a port per call ID using the DHT's UDX. One connection supports 256 bridges. Use `port`, `opened`, `signal`, `level` and `close`. Events are `open`, `signal`, `level` and `close`.

</details>

## Storage

Storage keeps device-only tables in a Hyperbee (a key-value store on a core) or in RocksDB. Each
queued write runs in its own local transaction. If one fails to save, the next starts from saved
data, and the failed change stays out of later writes.

```js
import { Storage } from '@cero-base/core'
import { spec } from './spec/index.js' // from build(), with a local block holding drafts

const local = new Storage({ dir: './local', spec: spec.local, backend: 'bee' })
await local.ready()
await local.put('drafts', { text: 'hi' })
const { data } = await local.get('drafts', { limit: 10 })
```

| Member                                                                | Does                                                                 |
| --------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `new Storage({ dir, spec, backend: 'bee', root, store, storageKey })` | A Hyperbee in its own Corestore under `dir`, or in `store`.          |
| `new Storage({ dir, spec, backend: 'rocks', root })`                  | A RocksDB column family in `dir`'s storage. No `storageKey`.         |
| `put`, `set`, `get`, `del`, `watch`                                   | As on a `Database`, with the same queries.                           |
| `suspend()`, `resume()`                                               | Pause the store under it, and everything else on that store; resume. |

`storageKey`, 32 bytes, encrypts the bee at rest. `root` reuses an open storage. `total` can be
`null` when `limit` filled the page, and `total: true` counts it. Storage has no hooks, actions,
`tx` or indexes.

From a Cero build, pass `spec.local`. Cero's own local `Storage` is a bee in the Corestore under
`dir/main`, holding the seed, the handles' writer key pairs, pending joins, mail, the network
channel and your `local` tables.

## Blobs

Blobs keeps bytes in one Hyperblobs core, encrypted with its `encryptionKey`. A blob is addressed by
its position in the core, not by its content.

```js
import b4a from 'b4a'
import { Blobs } from '@cero-base/core'

// store, network and db from above
const blobs = new Blobs({ store, network, encryptionKey: db.encryptionKey })
await blobs.ready()
const blobId = await blobs.put(b4a.from('hello'))
const bytes = await blobs.get(blobId)
```

| Member                                                    | Does                                                                       |
| --------------------------------------------------------- | -------------------------------------------------------------------------- |
| `new Blobs({ store, encryptionKey, network, key, name })` | Open a blob core. `encryptionKey` is required.                             |
| `put(bytes)`, `put(readable)`                             | The blob id: `{ blockOffset, blockLength, byteOffset, byteLength }`.       |
| `get(blobId)`, `createReadStream(blobId)`                 | The bytes, fetched from peers when not on the device; or a stream of them. |
| `clear(blobId)`                                           | Drop its blocks from this device.                                          |
| `key`, `id`, `discoveryKey`, `core`                       | The core's key, its z32 id, its topic, and the core.                       |

`key` opens an existing blob core; `name` names a new one, `'blobs'` by default. A `network` syncs
the core over its existing connections and mirrors, but joins no topic of its own, so a reader
reaches the writer through a shared topic, such as a handle's. With a `network`, `store` is its
store or a session of it (`INVALID` otherwise).

`encodeId(coreKey, blobId, type)` and `decodeId(id)`, from `@cero-base/core/blobs/codec`, turn a
blob id into the one-string file id Cero stores, and back. `FileServer`, from
`@cero-base/core/blobs/server`, serves a file id at a local URL once ready:
`new FileServer({ store, resolve })`, `ready()`, `getLink(id)`, `close()`. `cero.put(room.files, …)`
is these three plus a `files` row.

## RPC

RPC connects two processes, such as a worker and a UI, over any duplex stream. One side serves and
the other calls, with typed hrpc commands on a length-framed pipe.

```js
import { RPCServer, RPCClient } from '@cero-base/core/rpc'
import HRPC from './rpc/index.js' // your own hrpc build, declaring a ping command
import * as schema from './schema/index.js' // and the hyperschema build it uses

// ipcA and ipcB: the two ends of a duplex pipe
const spec = { rpc: HRPC, schema }
const server = new RPCServer({ ipc: ipcA, spec })
server.rpc.onPing(async (m) => `pong:${m}`)
const client = new RPCClient({ ipc: ipcB, spec })
await server.ready()
await client.ready()
await client.rpc.ping('hi') // 'pong:hi'
```

Both constructors take `{ ipc, spec }`. Set `spec.rpc` to the generated hrpc class and `spec.schema` to its hyperschema.
The constructor calls `bindCodec(spec)` when the codec is missing, before it attaches the stream.
The commands declared by the build are available on `.rpc`. Decoded rows own their bytes, so callers can reuse the IPC buffer.

For Cero apps, import `serve` from `./spec/worker.js` and `cero` from `./spec/client.js`.
Call `serve(ipc, { storage })` in the worker and `cero(ipc, opts)` in the UI.

## How Cero puts them together

- `cero(dir, spec)` opens one Corestore under `dir/main`, and in it the local `Storage` above.
- It resolves the `Identity`, starts one `Network` and one `Mailbox`, and opens the root `Database` on the built `spec`: your list of handles and your devices.
- Every handle is another `Database` on `spec.handles.<type>`, with its own `Blobs` and a `Pairing`, sharing the root's network, identity and mailbox.
- The operators (`cero.put`, `cero.invite` and the rest) are thin wrappers over these, plus refs, file urls from a `FileServer`, and joins kept across restarts.
- In a split app, `serve` puts all of it behind an `RPCServer`, and the client reaches it through an `RPCClient`.

## Next

- [API reference](api.md): the surface Cero builds on these.
- [How it works](how-it-works.md): rotation, removal and joins, seen from the app.
- [Sharing](handles.md): what Cero does with pairing.
