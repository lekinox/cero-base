# Core primitives

[Docs](README.md) · Previous: [Errors](errors.md)

Use [Cero](quickstart.md) to build an app. Import Core directly when you need one of
the lower-level primitives for a tool, service or protocol test.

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

## One shape

Construct a resource with one options object. Pass other resources by name, as in
`new Mailbox({ network })`. Wait for `ready()` before using the resource and release it
when you finish. Push verification uses standalone functions.

```js
const network = new Network({ store })
try {
  await network.ready()
  // Use the network here.
} finally {
  await network.close()
}
```

## Identity

Each device has its own signing key. The identity certifies that key once. Other devices can verify both the user and the signing device from a message and its proof.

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

Read its fields after `ready()`: before it, the ones it derives (`id`, `topic` and, from a seed, its keys and proof) are `null`. None changes after. An identity holds nothing open, so it needs no `close()`.

| Member                                                                 | Does                                                                                                                                                                 |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new Identity({ seed, words, device })`                                | The identity a 16- or 32-byte `seed` writes, or a fresh one: `words` 12 (default) or 24. `device` is this device's keypair, a fresh one by default.                  |
| `new Identity({ publicKey, encryptionKey, device, proof, seed })`      | The identity as a stored or linked device holds it. `INVALID` unless `proof` chains `device` to it.                                                                  |
| `new Identity({ device, bare: true })`                                 | A device with no identity yet: its own key stands for the identity until one attests it. A fresh keypair by default.                                                 |
| `Identity.toSeed(phrase)`, `Identity.toPhrase(seed)`                   | Phrase to seed and back. `INVALID` for a phrase that is not BIP-39.                                                                                                  |
| `identity.toPhrase()`                                                  | Its phrase. `INVALID` on a linked device, which never has the seed.                                                                                                  |
| `id`, `publicKey`, `seed`, `encryptionKey`, `topic`, `device`, `proof` | Its z32 id and public key; the seed, `null` on a linked device; a symmetric key from the seed; the swarm topic it announces on; this device's keypair and proof.     |
| `identity.sign(data)`                                                  | A proof over `data`: this device's signature, under its chain to the identity.                                                                                       |
| `Identity.verify(proof, data, publicKey)`                              | `{ identity, device }`: whom the proof chains to and who signed, or `null`. `data` `null` checks the chain alone; `publicKey` is the identity expected, any without. |
| `identity.link(publicKey)`                                             | A proof for a new device of the identity, attested by this one.                                                                                                      |
| `Identity.chain(proof)`                                                | The keys a proof chains through, the identity first; empty when it is not a proof.                                                                                   |
| `Identity.seal(publicKey, message)`, `identity.unseal(box)`            | A box only that device opens; its bytes, or `null` when it does not open.                                                                                            |
| `Identity.randomKeyPair()`                                             | A fresh `{ publicKey, secretKey, id }`, for a device or a writer.                                                                                                    |
| `Identity.randomBytes(n)`                                              | `n` random bytes, 32 by default.                                                                                                                                     |

An identity is frozen, and `JSON.stringify` shows only its `id`. The identity's secret key is never kept. A device's writer is never its device keypair: every device authors its own.

## Network

[Hyperjoin](https://github.com/holepunchto/hyperjoin) plus wakeup, with one discovery session per topic. Every connection, the replicator's or injected, replicates the network's store, so every core in it rides every peer.

```js
import { Network } from '@cero-base/core'

// store: a Corestore; topic: 32 bytes; core: a hypercore in the store
const net = new Network({ store, channel: 'my-app' })
await net.ready()
const discovery = net.join(topic) // pinned: announce and look up now
await net.flush({ timeout: 2000 }) // wait for the DHT, 2 s at most
net.attach(core) // keep it on the mirrors too
```

| Option         | Meaning                                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `store`        | A Corestore. `REQUIRED`. Every connection replicates it.                                                                     |
| `channel`      | Only peers on the same channel meet.                                                                                         |
| `mirrors`      | Mirror keys, strings or bytes: attached cores are kept on them.                                                              |
| `bootstrap`    | `[{ host, port }]` DHT nodes.                                                                                                |
| `firewall`     | `(remotePublicKey, payload) => boolean`: `true` refuses the connection.                                                      |
| `relayThrough` | Blind relay keys, strings or bytes: a connection uses one only when a direct one fails.                                      |
| `presence`     | By default, rotate 8 extra active topics, keep slots for 30 seconds, remember 8 peers per database and allow 40 connections. |
| `onerror`      | Background errors. The console without one.                                                                                  |

| Member                                                                         | Does                                                                                                                                                                  |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `net.join(topic, { pin })`                                                     | Returns a `Discovery`. Pinned by default. Use `{ pin: false }` for topic rotation.                                                                                    |
| `net.state(topic)`                                                             | `'pinned'`, `'autostarted'`, `'discovering'` or `'inactive'`; `null` when not joined.                                                                                 |
| `net.flush({ timeout })`                                                       | Wait for pending announces, lookups and dials, `timeout` ms at most (500).                                                                                            |
| `net.mirrorsFor(key)`                                                          | The two closest configured mirror keys for a room or core, or all keys if fewer. A room and its push notifications use the same selection.                            |
| `net.attach(core)`                                                             | Keep a core or a database's bee on the mirrors while its writers are offline. A mirror drops it once it closes.                                                       |
| `net.replicates(store)`                                                        | Whether `store` is this network's store or a session of it: only those cores ride its connections.                                                                    |
| `net.suspend()`, `net.resume()`                                                | Drop the sockets and keep the state; come back.                                                                                                                       |
| `net.inject(stream, { isInitiator })`                                          | Feed in a connection you made yourself, a Bluetooth link or an in-process pipe. `isInitiator` picks the handshake side of a raw duplex. Returns the encrypted stream. |
| `net.peering()`                                                                | The mirror client, built on first use.                                                                                                                                |
| `net.closePeering()`                                                           | Stop mirroring before the databases close; `peering()` throws `CLOSED` after.                                                                                         |
| `replicator`, `dht`, `peers`, `connections`, `suspended`, `wakeup`, `presence` | The live Hyperjoin replicator, its DHT and their state.                                                                                                               |
| `'connection'` event                                                           | `(stream, info)` per connection.                                                                                                                                      |

### Control discovery

```js
const presence = { active: 8, idle: 30000, known: 8, connections: 40 }
const net = new Network({ store, presence })
await net.ready()
```

Set `known: 0` to disable dialing remembered peers. Devices over the connection limit retry later.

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

A multi-writer database checks permissions, runs hooks and manages membership as it applies each batch.
Pass a Corestore, an identity and a built spec. Add a network for replication.

`Database` opens its own private `Replica` to manage Autobee, including the writer, trusted views and replay.
`Network` owns the Hyperjoin `Replicator` that connects peers. Apps can share one network across databases.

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
  encryptionKey: Identity.randomBytes(32) // the room's own: a join hands it out
})
await db.ready()
await db.bootstrap({ name: 'laptop' }) // this device writes first, as owner

db.before('put', (ctx) => {
  if (ctx.name === 'messages' && !ctx.row.text) return false
})
await db.put('messages', { text: 'hi' })
const { data } = await db.get('messages', { limit: 10, reverse: true })
```

`spec` is one built scope, with `database`, `dispatch` and `meta`: the root database opens on the built `spec` itself, a handle on `spec.handles.<type>`.

| Option          | Meaning                                                                                                                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store`         | A Corestore. `REQUIRED`. With a `network`, its store or a session of it (`INVALID`).                                                                                                              |
| `identity`      | Who writes: its device signs the admissions. `REQUIRED`.                                                                                                                                          |
| `spec`          | The scope above. `INVALID` without `database` and `dispatch`.                                                                                                                                     |
| `network`       | Replicates it. Without one it stays on the device.                                                                                                                                                |
| `key`           | Open an existing database. A new one without.                                                                                                                                                     |
| `encryptionKey` | Its encryption key. `REQUIRED`. A join hands it out, so never the identity's.                                                                                                                     |
| `epochs`        | The keys it rotated to, as a join delivers them.                                                                                                                                                  |
| `keyPair`       | This device's writer keypair, a fresh one by default. Never its device keypair (`INVALID`).                                                                                                       |
| `namespace`     | The Corestore namespace, `'cero'`.                                                                                                                                                                |
| `pinned`        | Always announce and look up, outside the network's presence budget.                                                                                                                               |
| `root`          | The identity's own database: a device key past a removed one stands while a device of the identity is seated on it. In a handle it stands once a device of the identity tells it.                 |
| `push`          | Push a notification through the network's mirrors after a local write to a ref whose meta declares `push`, naming the ref; one in flight and the latest block once more after it. Off by default. |
| `onerror`       | Ops skipped or refused at apply, and the log's own errors.                                                                                                                                        |
| `parent`        | A database this one follows, as a handle follows its root: behind there, it is behind here too.                                                                                                   |

| Method                                               | Does                                                                                                                                                            |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `put(name, row)`                                     | `{ data }`: insert into a collection, or overwrite by id, keeping `createdAt`. It stamps the timestamps, ignoring any you pass.                                 |
| `set(name, row, { upsert })`                         | `{ data }`, or `null` when `{ upsert: false }` finds no row. Merges, keeping `createdAt`.                                                                       |
| `get(name, idOrQuery)`                               | `{ data }`, or `{ data, total, size }` for a query, as Cero's `get`.                                                                                            |
| `del(name, id)`                                      | Delete by id, or clear a single.                                                                                                                                |
| `watch(name, query)`                                 | A stream of current `get` results. A slow reader may receive one snapshot for several changes.                                                                  |
| `changes(name, query)`                               | A stream of `{ changes, reset }`, the `{ prev, next }` rows since the last item.                                                                                |
| `since(name, mark)`                                  | `{ changes, reset, settle }`: rows changed since `settle()` last ran under `mark`, restarts included; all rows on `reset`. One caller.                          |
| `call(name, data)`                                   | Run an action. `INVALID` when no `after` hook is registered for it.                                                                                             |
| `tx(fn)`                                             | Writes through the provided transaction handle land in one atomic append. Other writes can land while the callback runs.                                        |
| `before(op, fn)`, `after(op, fn)`                    | Hooks on `'put'`, `'set'`, `'del'` or an action's name, for every ref, builtins included: check `ctx.name`. Each returns its remover.                           |
| `rotate()`                                           | `{ epoch }`: a new key sealed to every device. `INVALID` inside `tx`.                                                                                           |
| `bootstrap({ name, isMobile, recovering, timeout })` | Set this device up: the first writer and owner, or with `recovering: true` another device of an identity already in it.                                         |
| `claim({ timeout, own })`                            | Claim membership and register this device. `own: true` skips promises made to another device. Times out after 30 seconds. A withdrawn promise returns `DENIED`. |
| `whenWritable({ timeout })`                          | Resolves once this device can write. `TIMEOUT` after 30000 ms; `0` waits for good.                                                                              |
| `learn(epochs)`                                      | Keep epochs handed over after the open: each once its announcement applied here and the secret meets the commitment it carries.                                 |
| `removeWriter(publicKey)`                            | Remove a device, by its writer keypair's public key.                                                                                                            |
| `setActive(on)`                                      | `true` ranks it as just used on the swarm, `false` ranks it last: a slot only while one is spare, until the next update.                                        |

It also has `key`, `discoveryKey`, `writerKey`, `writable`, `encryptionKey`, `address` (where joins are sealed to), `keyPair`, `length`, `view`, `behind`, `pushing` and `known` (the network keys of the devices it last replicated with, the latest first, kept on this device's writer core), and emits:

| Event                    | Carries                                                                                                                                                                                |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `update`                 | A `Set` of the ref names a batch changed, `'*'` for any. A batch that changes no row emits none.                                                                                       |
| `apply`                  | `{ op, name, row, writerKey, seq, length }` for each applied op, local or replicated. `length` is the writer's length at the op: an op applied again after a reorder carries the same. |
| `writable`, `unwritable` | This device gained or lost write. `writable` fires once the view holds its admission, so a read on it sees this device's row.                                                          |
| `epoch`                  | The keyring learned an epoch, from an envelope or its own rotation.                                                                                                                    |
| `behind`                 | The database's version, once it is past this build's contract.                                                                                                                         |

### Database versions

New databases start at `spec.meta.target`. An owner or admin upgrades an older database
on open or in the first write batch. Versions only increase.

- **`UNSUPPORTED`** means the database version lacks a field or operation. Each operation replays at its original version.
- **`BEHIND`** means the database passed this build's `spec.meta.version`. Check `db.behind` and update. Newer operations wait for replay. Only leaving is allowed.

### Register a device

| Device                                     | Action                                                                           |
| ------------------------------------------ | -------------------------------------------------------------------------------- |
| First device on a new database             | `await db.bootstrap({ name })` creates the owner.                                |
| Recovering another device of your identity | `await db.bootstrap({ recovering: true })` claims access and records the device. |
| Invited member or new device of a member   | [Open with the keys](#join-and-claim-membership), then call `await db.claim()`.  |

Only the first batch adds an owner directly. Each later device signs for its own writer.
A claim waits for membership or a promise of admission and retries if that record changes.
Readers claim membership without write access.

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
seated device that includes those blocks in its history. It returns `false` on timeout.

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

Share the 32-byte address. Keep its secret private. Messages travel directly between
connected devices or wait on a shared mirror. Sign the message if the receiver needs to
verify who sent it.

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
the source core. Make `onmessage` safe to run twice.

| `onmessage` result | What happens                                                                |
| ------------------ | --------------------------------------------------------------------------- |
| Resolves           | Marks the message handled for 30 days. A mirror can deliver it again later. |
| Returns `false`    | Discards the message locally, like a message that cannot be decrypted.      |
| Throws             | Calls `onerror` and keeps the message for retry.                            |
| Takes too long     | Frees one of 16 slots after `timeout`. The message stays in the inbox.      |

<details>
<summary>Storage limits and cleanup</summary>

- The receive timeout also limits how long an announced message can take to arrive.
- `send` uses the network's mirrors unless you pass `{ mirrors }`. Both sides need a common mirror for offline delivery. A mirror returns only the newest 32 waiting messages per address.
- On startup, the outbox drops undelivered messages older than 30 days and erases their cores. Preserve `createdAt` in a custom store to enforce this limit.
- Each end keeps a copy by default. `keep: false` erases the sender's copy after delivery or the receiver's after handling. Mirrors keep their copies.
- If the inbox closes during cleanup, erasure resumes on startup. An interrupted read is retried on startup and the local copy stays regardless of `keep`.

</details>

## Pairing

Using Cero? [Share a handle](handles.md#invite-someone) in two calls.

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

On the other device, open the database with the **same store and writer** that sent the join.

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
Here `approve` asks the user for a decision.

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

| Result                   | What to do                                                                                                                         |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `TIMEOUT`                | Retry with the same writer. The default is 30 seconds. `timeout: 0` waits until expiry, indefinitely for an invite without expiry. |
| `CLOSED`                 | Check the abort signal or reopen the mailbox.                                                                                      |
| `DENIED`                 | Read `err.reason`. A member can give a reason, or the database can return `revoked`, `spent` or `removed`.                         |
| `EXPIRED`                | Ask for a new invite.                                                                                                              |
| `BEHIND`                 | Update the app before joining.                                                                                                     |
| `UNKNOWN` when answering | Refresh the pending list. Another device may have answered.                                                                        |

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
3. Approval spends a single-use invite. A dedicated address creates a promise in `requests` with `STATUS.ADMITTED`. A database address admits the member and device immediately.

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

The receiving end of a blind push: a proof of one block of a writer's core, encrypted with the
database key, that a mirror built and the platform delivered. Verified against the device's own
storage, so it holds only for a writer the device already stores, and only for one of the handle's
`writers`, the writer keys that may write to the database now.

```js
import { topic, verify, decrypt } from '@cero-base/core/push'

const id = topic(payload) // the topic the push names, the database's discovery key in hex, or null
// storage: the corestore's, `store.storage`, live or opened read-only; handles: [{ id, key, writers }]
const hit = await verify(storage, payload, handles) // { id, key, length, newer, ref, block } or null
const op = await decrypt(storage, hit, { encryptionKey, epochs }) // the op's bytes, or null
```

Treat `topic(payload)` as a hint until `verify` succeeds.

| Field on `hit` | Meaning                                           |
| -------------- | ------------------------------------------------- |
| `newer`        | The proved length exceeds the local copy.         |
| `ref`          | The ref the sender wrote to.                      |
| `block`        | The written block, if it fit in the notification. |

`decrypt` returns operation bytes for the spec's dispatcher. A missing block, unknown
rotation epoch or wrong key returns `null`. Pass the epochs from `keyring.all()`.

Open the database with `push: true` to notify mirrors after local writes to refs marked `push`.

## Call

The media transport of a call: a connection to each device in it, by its call key on the network's DHT, and over each a UDP port on `127.0.0.1` for the app's WebRTC to send to and hear from. No STUN or TURN: two devices that cannot connect directly go through one of the network's blind relays. Media travels encrypted, as datagrams that may be dropped and never wait behind other media; signals travel as JSON, in order; how loud each device speaks travels in order too, a small number it sends when it changes.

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
call.on('peer', (key, port) => {}) // that device's media goes to 127.0.0.1:port, and comes back to the local port that sent last
call.on('signal', (key, { type, sdp }) => {}) // a WebRTC description from that device
call.signal(keys[0], { type: 'offer', sdp: '' })
call.on('level', (key, level) => {}) // how loud that device says it speaks
call.level(2)
await call.close()
```

| Member                                         | Does                                                                                                                                                                                                                          |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new Call({ dht, keyPair, id, relayThrough })` | `dht` is the network's; `keyPair` this device's call key pair, whose public key the others hold; `id`, a string or bytes, names the call on every device (`REQUIRED`); `relayThrough` the relay keys, the network's.          |
| `call.set(keys)`                               | The devices to hold, by call key, strings or bytes: new ones are dialed as the call opens, beside its own announce, missing ones closed. Its own key is skipped.                                                              |
| `call.peers`                                   | A `Map` from each device's key, in hex, to its local port, from its `'peer'` to its `'peer-close'`.                                                                                                                           |
| `call.signal(key, { type, sdp })`              | A WebRTC description, an `'offer'` or an `'answer'`, to that device on its newest connection, in order, 64 KiB at most. It waits while that connection opens, and is dropped when there is none. `INVALID` for anything else. |
| `call.level(level)`                            | How loud this device speaks, a small number, to every device it holds, and to each that connects later once its connection opens.                                                                                             |
| `call.suspend()`, `call.resume()`              | Close every connection and keep the keys; dial them all again at once. Of two called together, the last one wins.                                                                                                             |
| `call.connections`                             | A `Map` from each device's key, in hex, to its open connection.                                                                                                                                                               |
| `'peer'` event                                 | `(key, port)` when a device's port opens or changes: a reconnect gives a new port. A listener added later hears of the ports open already.                                                                                    |
| `'peer-close'` event                           | `(key)` once no connection to the device is left, open or opening: one opening holds it until it opens or gives up, at most the dial's own timeouts and the 3 s the hello has.                                                |
| `'signal'` event                               | `(key, { type, sdp })` from a device.                                                                                                                                                                                         |
| `'level'` event                                | `(key, level)` from a device.                                                                                                                                                                                                 |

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
| Invalid signal    | Non-JSON input or more than 64 KiB closes the bridge.                                                                                               |

The port accepts datagrams only from this host. Incoming media goes to the pinned local
port or the last one that sent to it.

#### Lower-level exports

- `new Peers({ dht, keyPair, relayThrough })` manages connections with `add`, `remove`, `set`, `keys`, `connections`, `connecting`, `suspend` and `resume`. Events are `connection`, `disconnection` and `gone`.
- `new Bridge({ stream, id, udx })` creates a port per call ID using the DHT's UDX. One connection supports 256 bridges. Use `port`, `opened`, `signal`, `level` and `close`. Events are `open`, `signal`, `level` and `close`.

</details>

## Storage

Storage keeps device-only tables on Hyperbee or RocksDB. Each queued write uses a separate local transaction.
If a flush fails, the next write starts from committed data. The failed change stays out of later writes.

```js
import { Storage } from '@cero-base/core'
import { spec } from './spec/index.js' // from build(), with a local block holding drafts

const local = new Storage({
  dir: './local',
  spec: { database: spec.local.database, meta: spec.meta.local },
  backend: 'bee'
})
await local.ready()
await local.put('drafts', { text: 'hi' })
const { data } = await local.get('drafts', { limit: 10 })
```

| Member                                                                | Does                                                                                                                                                            |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new Storage({ dir, spec, backend: 'bee', root, store, storageKey })` | A Hyperbee in its own Corestore under `dir`, or in `store`. `storageKey`, 32 bytes, encrypts it at rest.                                                        |
| `new Storage({ dir, spec, backend: 'rocks', root })`                  | A RocksDB column family in `dir`'s storage. No `storageKey`.                                                                                                    |
| `put`, `set`, `get`, `del`, `watch`                                   | As on a `Database`, with the same queries; `total` can be `null` when `limit` filled the page, and `total: true` counts it. No hooks, actions, `tx` or indexes. |
| `suspend()`, `resume()`                                               | Pause the store under it, and everything else on that store; come back.                                                                                         |

From a Cero build, its `spec` is `{ database: spec.local.database, meta: spec.meta.local }`. In Cero, the device's local `Storage` is a bee in the same Corestore under `dir/main`, holding the seed, the handle writer keypairs, pending joins, mail, the channel and the `local` scope.

## Blobs

Bytes in one Hyperblobs core, addressed by position (not by content) and encrypted with its `encryptionKey`.

```js
import b4a from 'b4a'
import { Blobs } from '@cero-base/core'

// store, network and db from above
const blobs = new Blobs({ store, network, encryptionKey: db.encryptionKey })
await blobs.ready()
const blobId = await blobs.put(b4a.from('hello'))
const bytes = await blobs.get(blobId)
```

| Member                                                    | Does                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new Blobs({ store, encryptionKey, network, key, name })` | `encryptionKey` is required. `key` opens an existing blob core; `name` names a new one, `'blobs'`. `network` replicates the core over the connections it already has and through its mirrors, and joins no topic of its own: a reader reaches the writer through a topic they share, such as a handle's. |
| `put(bytes)`, `put(readable)`                             | The blob id: `{ blockOffset, blockLength, byteOffset, byteLength }`.                                                                                                                                                                                                                                     |
| `get(blobId)`, `createReadStream(blobId)`                 | The bytes, fetched from peers when not on the device; or a stream of them.                                                                                                                                                                                                                               |
| `clear(blobId)`                                           | Drop its blocks from this device.                                                                                                                                                                                                                                                                        |
| `key`, `id`, `discoveryKey`, `core`                       | The core's key, its z32 id, its topic, the core.                                                                                                                                                                                                                                                         |

With a `network`, `store` is the network's store or a session of it (`INVALID` otherwise): a network replicates its own store only.

`encodeId(coreKey, blobId, type)` and `decodeId(id)`, from `@cero-base/core/blobs/codec`, turn that into the one-string file id Cero stores. `FileServer`, from `@cero-base/core/blobs/server`, serves a file id at a local url, listening once ready: `new FileServer({ store, resolve })`, `ready()`, `getLink(id)`, `close()`. `cero.put(room.files, …)` is these three plus a `files` row.

## RPC

A typed channel over any duplex stream: hrpc on a length-framed pipe. One side serves, the other calls, and the pair is what separates a worker from a UI.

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
