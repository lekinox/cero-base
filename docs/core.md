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

| Option         | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store`        | A Corestore. `REQUIRED`. Every connection replicates it.                                                                                                                                                                                                                                                                                                                                                                          |
| `channel`      | Only peers on the same channel meet.                                                                                                                                                                                                                                                                                                                                                                                              |
| `mirrors`      | Mirror keys, strings or bytes: attached cores are kept on them.                                                                                                                                                                                                                                                                                                                                                                   |
| `bootstrap`    | `[{ host, port }]` DHT nodes.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `firewall`     | `(remotePublicKey, payload) => boolean`: `true` refuses the connection.                                                                                                                                                                                                                                                                                                                                                           |
| `relayThrough` | Blind relay keys, strings or bytes: a connection uses one only when a direct one fails.                                                                                                                                                                                                                                                                                                                                           |
| `presence`     | `{ active, idle, known, connections }`, the budget for topics in the rotation: how many announce at once besides the ones in use, 8, and the ms a topic keeps announcing after its last use, or keeps a slot, 30000. `known` is how many devices a database keeps to dial by their keys, 8, 0 for none. `connections` is how many connections the network keeps at once, 40: a device that dials in past it is told to try later. |
| `onerror`      | Background errors. The console without one.                                                                                                                                                                                                                                                                                                                                                                                       |

| Member                                                                         | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `net.join(topic, { pin })`                                                     | A `Discovery`. Pinned by default: it announces and looks up until destroyed, outside the budget; `pin: false` puts it in the rotation. It has `state`, `active`, `activate()` to pin and look up now, `deactivate()` to unpin, `touch()` to say it was just used (it ranks first and reads `pinned` until `idle` ms after its last use) and `release()` to rank it last, `know(keys)` to name the devices that held the topic before, each dialed by its network key whenever the topic is on the network, `flush()`, which waits for the current query with no bound, and `destroy()`. A topic joined twice is one session, pinned while any join pins it and left on the last destroy. |
| `net.state(topic)`                                                             | `'pinned'`, `'autostarted'`, `'discovering'` or `'inactive'`; `null` when not joined.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `net.flush({ timeout })`                                                       | Wait for pending announces, lookups and dials, `timeout` ms at most (500).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `net.mirrorsFor(key)`                                                          | The two closest configured mirror keys for a room or core, or all keys if fewer. A room and its push notifications use the same selection.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `net.attach(core)`                                                             | Keep a core or a database's bee on the mirrors while its writers are offline. A mirror drops it once it closes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `net.replicates(store)`                                                        | Whether `store` is this network's store or a session of it: only those cores ride its connections.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `net.suspend()`, `net.resume()`                                                | Drop the sockets and keep the state; come back.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `net.inject(stream, { isInitiator })`                                          | Feed in a connection you made yourself, a Bluetooth link or an in-process pipe. `isInitiator` picks the handshake side of a raw duplex. Returns the encrypted stream.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `net.peering()`                                                                | The mirror client, built on first use.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `net.closePeering()`                                                           | Stop mirroring before the databases close; `peering()` throws `CLOSED` after.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `replicator`, `dht`, `peers`, `connections`, `suspended`, `wakeup`, `presence` | The live Hyperjoin replicator, its DHT and their state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `'connection'` event                                                           | `(stream, info)` per connection.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

Two peers that join a topic at once meet right away. A connection whose peer never answers is dropped after 3 s; one that drops is redialed, backing off up to 10 min. On `resume()` and on a network change the topics that announce run their queries again. A query that fails, then or when a topic starts announcing, runs again after 1 s, 5 s, 20 s, then every 60 s until it goes through. After a network change this peer also announces where it is now reached. The rotation runs on every join, pin and touch, and every 5 s: the top `active` topics by their last touch announce, and a touched topic moves in once a slot has been held `idle` ms.

`channelTopic(topic, channel)` is the topic a channel really joins.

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

| Method                                               | Does                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `put(name, row)`                                     | `{ data }`: insert into a collection, or overwrite by id, keeping `createdAt`. It stamps the timestamps, ignoring any you pass.                                                                                                                                                                                                                                                |
| `set(name, row, { upsert })`                         | `{ data }`, or `null` when `{ upsert: false }` finds no row. Merges, keeping `createdAt`.                                                                                                                                                                                                                                                                                      |
| `get(name, idOrQuery)`                               | `{ data }`, or `{ data, total, size }` for a query, as Cero's `get`.                                                                                                                                                                                                                                                                                                           |
| `del(name, id)`                                      | Delete by id, or clear a single.                                                                                                                                                                                                                                                                                                                                               |
| `watch(name, query)`                                 | A stream of current `get` results. A slow reader may receive one snapshot for several changes.                                                                                                                                                                                                                                                                                 |
| `changes(name, query)`                               | A stream of `{ changes, reset }`, the `{ prev, next }` rows since the last item.                                                                                                                                                                                                                                                                                               |
| `since(name, mark)`                                  | `{ changes, reset, settle }`: rows changed since `settle()` last ran under `mark`, restarts included; all rows on `reset`. One caller.                                                                                                                                                                                                                                         |
| `call(name, data)`                                   | Run an action. `INVALID` when no `after` hook is registered for it.                                                                                                                                                                                                                                                                                                            |
| `tx(fn)`                                             | Writes through the provided transaction handle land in one atomic append. Other writes can land while the callback runs.                                                                                                                                                                                                                                                       |
| `before(op, fn)`, `after(op, fn)`                    | Hooks on `'put'`, `'set'`, `'del'` or an action's name, for every ref, builtins included: check `ctx.name`. Each returns its remover.                                                                                                                                                                                                                                          |
| `rotate()`                                           | `{ epoch }`: a new key sealed to every device. `INVALID` inside `tx`.                                                                                                                                                                                                                                                                                                          |
| `bootstrap({ name, isMobile, recovering, timeout })` | Set this device up: the first writer and owner, or with `recovering: true` another device of an identity already in it.                                                                                                                                                                                                                                                        |
| `claim({ timeout, own })`                            | Seat this device's writer once your identity's member row arrives, or the promise a join on an invite with its own address got: the claim then writes the member row. A member's reader device takes none. With `own`, a promise made for another of your devices is left to that device. `TIMEOUT` after 30000 ms; `DENIED`, with the reason, when the promise was withdrawn. |
| `whenWritable({ timeout })`                          | Resolves once this device can write. `TIMEOUT` after 30000 ms; `0` waits for good.                                                                                                                                                                                                                                                                                             |
| `learn(epochs)`                                      | Keep epochs handed over after the open: each once its announcement applied here and the secret meets the commitment it carries.                                                                                                                                                                                                                                                |
| `removeWriter(publicKey)`                            | Remove a device, by its writer keypair's public key.                                                                                                                                                                                                                                                                                                                           |
| `setActive(on)`                                      | `true` ranks it as just used on the swarm, `false` ranks it last: a slot only while one is spare, until the next update.                                                                                                                                                                                                                                                       |

It also has `key`, `discoveryKey`, `writerKey`, `writable`, `encryptionKey`, `address` (where joins are sealed to), `keyPair`, `length`, `view`, `behind`, `pushing` and `known` (the network keys of the devices it last replicated with, the latest first, kept on this device's writer core), and emits:

| Event                    | Carries                                                                                                                                                                                |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `update`                 | A `Set` of the ref names a batch changed, `'*'` for any. A batch that changes no row emits none.                                                                                       |
| `apply`                  | `{ op, name, row, writerKey, seq, length }` for each applied op, local or replicated. `length` is the writer's length at the op: an op applied again after a reorder carries the same. |
| `writable`, `unwritable` | This device gained or lost write. `writable` fires once the view holds its admission, so a read on it sees this device's row.                                                          |
| `epoch`                  | The keyring learned an epoch, from an envelope or its own rotation.                                                                                                                    |
| `behind`                 | The database's version, once it is past this build's contract.                                                                                                                         |

A database is at a version of the app, kept in its view. A new one starts at `spec.meta.target`, and an owner's or an admin's device on a build whose target is higher moves it there with an `upgrade` op of its own once it opens it, or with its first write if that comes sooner, in the same batch. It never goes down. Every device writes as the database's version: a write naming what that version lacks throws `UNSUPPORTED`, and an op applies as the version it was written at, so what its author's version lacked stays as stored. Past this build's contract, `spec.meta.version`, the database is behind: `behind` holds the version, ops written past the contract wait until an update applies the log again, and every write throws `BEHIND` but a member's own leaving.

Who writes:

- **Another device of yours** opens the same key and runs `db.bootstrap({ recovering: true })`. It claims its seat, then records its device row.
- **A member you invited** needs nothing: its join seats it, and `db.whenWritable()` resolves once that lands.
- **A member's new device** opening a database it has the key of runs `db.claim()`. Once its identity's member row arrives it admits itself, an add-writer its device signs from its own core, and resolves when it writes. A reader's device holds no seat. A claim the database refused is made again once the member row or a promise is new. A device whose identity was let in through an invite with its own address runs it too: there is no member row until then, the claim writes it, and for a reader it resolves at that row.
- Only the genesis batch names a member directly. Everyone after comes in through a join, and a device seats only itself: an add-writer for another core is ignored.

Keys: `db.rotate()` opens a new key sealed to every device row, and rotations on one device run one after another. A removal by a device that may remove carries its rotation: it resolves with the new key in place, sealed to the devices that stay, and the device's other writes wait until both are in the log. Such a device also rotates the key by itself when the devices change any other way, a database's first removal included. A device joining later reads the epochs it is handed, `epochs`, never the envelopes sealed to others. See [How it works](how-it-works.md).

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

A device's mailbox: it receives at the addresses it holds the secret of, and sends to any address. An address is 32 bytes you can share; anyone can send to it, only its secret opens what arrives. A message is delivered directly when the two devices connect, and otherwise through a mirror: at once to an owner who is receiving, or when they come back.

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

- **Kept until stored.** The outbox keeps a message until a device or a mirror stored it, the inbox until `onmessage` resolves. Persistent boxes, `new Mailbox({ network, inbox, outbox })`, each any `{ list, get, put, del }`, keep that across a restart. A message nobody stored 30 days after it was sent is dropped at the next start, unsent, and its core erased; the age is the `createdAt` `send` puts on its row, so a box that keeps no `createdAt` keeps it until stored. A message may arrive twice, and short of those 30 days never not at all; once handled, it is not handed over again, though a mirror still holds it. The inbox remembers what it handled at an address for 30 days: one a mirror still announces after that comes again.
- **No message in the boxes.** The outbox keeps a message sealed to its address; the inbox keeps which core it came in, and reads it from there.
- **A throwing `onmessage`** keeps the message and reports to `onerror`, the constructor option.
- **A slow `onmessage`.** Sixteen messages are read and handled at a time; one still being handled after 30 seconds stays in the inbox and makes room for the next. `receive(secret, onmessage, { timeout })` sets those 30 seconds, and how long an announced message has to arrive.
- **An `onmessage` that resolves `false`** turns the message away: nothing of it stays on this device, as for one that does not open.
- **Mirrors.** `send(address, message, { mirrors })` picks where a message waits, the network's mirrors by default. An open inbox hears of it from its own network's mirrors the moment one stores it, so the two sides need a mirror in common. A mirror storing it counts as delivered, and a mirror hands over only the newest 32 messages waiting for one address: with more waiting while the owner is offline, the older ones are not delivered.
- **Kept by default.** Each message travels in a core of its own, which both ends keep. `send(address, message, { keep: false })` erases the sender's copy once a device or a mirror stored it; `receive(secret, onmessage, { keep: false })` erases each message from the receiving device once handled; one handled as its inbox closed is erased when the mailbox next opens, before it readies its network. A message that was being read when the app was killed or its inbox closed is handed over at the next start and stays on the device, whatever `keep` says or `onmessage` resolves. A mirror keeps its copy either way.
- **Anonymous.** A message carries no sender. One that needs a sender signs itself.

## Pairing

A Cero handle is a Core `Database`: its log holds the rows, members and invites. Pairing is how someone new gets into it: a member mints an invite, the joiner uses it and gets back the keys that open the database. In Cero, a handle does all of this for you: `cero.invite(room)` on one side, `cero.open(me.room, invite)` on the other.

A device sets up once, then pairs per database:

```js
import { Identity, Network, Mailbox } from '@cero-base/core'

// once per device: who you are, how you connect, where replies arrive. store: a Corestore
const identity = new Identity()
await identity.ready()
const network = new Network({ store })
const mailbox = new Mailbox({ network })
```

```js
import { Pairing } from '@cero-base/core'

// a member, with the room open: room is a ready Database
const pairing = new Pairing({ mailbox, db: room })
const invite = await pairing.invite({ role: 'member', ttl: '1h' }) // share this string
```

```js
import { Database, Pairing } from '@cero-base/core'

// the joiner, with only the invite; spec from build()
const keys = await Pairing.join(mailbox, invite, { identity, spec: spec.handles.room })

// the keys open the room
const room = new Database({
  store,
  identity,
  network,
  spec: spec.handles.room,
  key: keys.key, // which room
  encryptionKey: keys.encryptionKey, // how to read it
  epochs: keys.epochs, // and every key it rotated to
  keyPair: keys.writer // the writer core the join was written in
})
await room.ready()
await room.whenWritable() // skip for a reader: it never becomes writable
```

The invite string carries:

- `key`, the database's key, and `address`, where its join is sealed to. An invite has an address of its own once the database's version keeps the secret behind it on the invite's record; until then it is the address the database's encryption key owns.
- `seed`, whose keypair proves the join.
- `link`, the node that added the invite's record. The join links it, so no member applies a join before its invite, even one minted on a device that was offline.
- `expires`, and `data`, an optional payload the app reads before joining.
- `stamp`, the version of the database its record was written at. The join is written at it too, and `Pairing.join` throws `BEHIND` on an app built below it: update the app, then join. Once the database is past the version it started at, a Cero release from before the stamp refuses the invite with `INVALID_INVITE`, as it does any invite with an address of its own.

It names no mirrors: each side waits on its own network's, so give every device the same ones. The database keeps the invite's public id, role, expiry, and whether it is reusable or needs confirming, never its seed. With an address of its own it also keeps that address's secret, so every device that has the record opens the invite's joins and proves their answers. `ttl` is ms or a duration like `'12h'`. A reusable invite grants member at most, so a higher rank is handed out once.

How a join goes:

1. **Write.** `Pairing.join` writes the join as the first block of the joiner's own writer core, in the network's store: open the database from that same store. It is sealed to the invite's address, so only members read who joins. It carries two signatures: the invite's over the writer, and the joiner's over the invite, the writer and the reply address.
2. **Reach.** The core is announced to the database's peers and left on the mirrors. Any member device with the database open pulls it in.
3. **Admit.** Apply checks both signatures and the invite's record, and turns away a member removed after the invite was minted. Then, in one step, it adds the member and the device, seats the writer when the role writes, and spends a single-use invite. Under an invite with its own address it adds nobody yet: it writes the join's row in `requests` as `admitted` and `promised`, at the role, and spends a single-use invite.
4. **Keys.** Every device of a member that can invite, and is not behind, offers the keys to the joiner's reply address while it is online, directly and on the mirrors. The first one read settles it for everyone, and a member back online picks up what is still owed. A promised joiner is offered its keys until its invite expires or the join is 30 days old, and a read settles nothing: the joiner opens the database with the keys and runs `db.claim()`, which adds the member at the promised role and seats the device. Any device of that identity holding the keys may run it. A member that can invite deletes the promised row once the joiner's device is seated. A rotation is sealed to promised devices too, while their invite lasts, so a joiner let in before one reads on after her claim. A device that is removed takes with it every request that stands on its key: its own promise, and a join, waiting or promised, whose chain passes through it. A promise is withdrawn by `pairing.deny(id, reason)` from a member that can remove, by revoking its invite unless that join used it up, and at the invite's expiry or 30 days after the join when no device took the seat: the joiner gets `DENIED` and the reason, and so does a `db.claim()` on a device that holds the keys, waiting or made after. Under an invite with its own address an answer, the keys or a refusal, carries a tag only that invite's secret and the joiner's reply address make, and `Pairing.join` ignores any other.
5. **Expiry.** Apply has no clock: past an invite's expiry, a member that can remove drops the invite and any joiner still without keys. A joiner still without keys 30 days after the join is dropped the same way, whatever the invite's expiry.

A join resumed with the same `writer` still hears its reply. `Pairing.join` takes a `timeout` (30000 ms; `0` waits until the invite expires, or for good when it never does) and a `signal`; closing the mailbox stops it too. Pass `keep` to save the answer, the keys or the `DENIED`, before the join settles: the reply stays in the mailbox until it resolves, so a join resumed after a crash gets it again. An answer being kept when the invite expires still settles the join; one `keep` fails on past the expiry ends it with `EXPIRED`.

`Pairing.cancel(mailbox, invite, { spec, writer })` takes a waiting join back: the same `writer` says so after its join, and the database drops its request unless a member let it in first. Nobody is turned away, and the request is gone from `requests` on every device. It resolves once a peer or a mirror holds the cancel, and rejects `CLOSED` if the mailbox closes first; called again with the same `writer`, it announces the cancel it wrote.

### Accepting or rejecting a join

A plain invite admits the joiner by itself: the invite is the approval. An invite minted with `confirm: true` holds each join as a request until a member answers it:

```js
import { STATUS } from '@cero-base/core/utils'

// The app decides which requests to approve.
const invite = await pairing.invite({ confirm: true })

for await (const { data: requests } of room.watch('requests', { status: STATUS.ASKING })) {
  for (const request of requests) {
    // request.identity: who is asking. request.role: what for, the invite's role
    if (await approve(request)) await pairing.accept(request.id)
    else await pairing.deny(request.id, 'not now')
  }
}
```

- Requests are rows of `requests`, by the joiner's writer id, with the `role` they ask for: they survive a restart and the first member to answer settles it for all. The rows also hold admitted joins until their keys are read (`status: STATUS.ADMITTED`), hence the filter.
- `pairing.accept(id)` admits the joiner at the invite's role. `pairing.accept(id, { role })` can grant a lower one: `INVALID` for a role that is not a rank or is above the invite's, `REFUSED` above your own. It throws `EXPIRED` once the invite has expired.
- `pairing.accept(id, { proof })` admits the joiner as a device of your own identity, not as a member: `proof` is `identity.link(request.key)`, your device attesting theirs. Apply checks the chain ends at the request's key under your identity (`REFUSED` otherwise), seats the writer under your member with the proof on its device row, and the reply carries that `proof`. A joiner with no identity yet joins as `new Identity({ device, bare: true })` and becomes `new Identity({ publicKey, encryptionKey, device, proof })` from the reply.
- `pairing.deny(id, reason)` turns the joiner away; their `Pairing.join` rejects with `DENIED` and your reason.
- Both throw `UNKNOWN` for an id nothing waits under: answered already, here or on another device, or not seen yet.
- `pairing.revoke(invite)` takes the code or the id of its `invites` row, needs the remove permission and turns the invite's waiting requests away too.
- A join the database turns away with an invite it knows is answered like an admission: `Pairing.join` rejects `DENIED` with `err.reason` `'revoked'`, `'spent'` or `'removed'`. A join with an invite it never held gets no answer. An invite that is spent or revoked answers the newest join made with it: an earlier one nobody had answered yet ends at its timeout. A live invite answers a removed identity the same way, the newest of her joins. `'removed'` also answers a device whose chain holds a removed device key: a removal keeps the key beside the removed members, for good.
- `Invite.parse(invite).discoveryKey` tells you which database an invite opens.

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

`topic` reads which database a push is about before anything is verified. `newer` is whether the
device is behind the proved length, `ref` the ref the write was on, as the sender's meta names it,
`block` the written block when it fit the push. `decrypt` opens that block as the writer's core
would, with the database's encryption key and the rotation epochs it has learned (`keyring.all()`),
and strips the envelope: the op bytes, for the spec's dispatch to decode. Null without a block, for
an epoch not among `epochs`, or another key. A database opened with `push: true` sends one through
its network's mirrors after a local write to a ref whose meta entry declares `push`.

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

Both devices dial, and of two connections opening at once both keep the newer; a connection that still carries packets is never replaced, and another dialing in meanwhile is turned away, so a device that comes back is reached once its old connection has been silent 3 s, plus a retry. Only the keys held are let in. A connection that drops is dialed again after 0.5 s, 1 s, then every 2 s, each plus up to 250 ms, for as long as the key is held; one that carried packets for 5 s starts that over. A dial goes through a relay after 3 failed tries, after 8 s without a connection, after a holepunch error, and from the start behind a randomizing NAT. Each side sends a keepalive every second, and a connection with no packet for 3 s, or no hello 3 s after it opens, is dropped. A network change dials the waiting devices at once. The port takes datagrams from this host only, and sends what comes from the other device to the local port pinned, or else to the one that last sent to it. Until the other end opens, the newest 32 signals and 64 datagrams wait, and so do the newest 64 datagrams that come before the app has sent any. A signal from the other end that is not JSON or is over 64 KiB closes that bridge. A key pair holds one `Call` at a time on a DHT; another can take it once the first is closed.

`Call` is made of two parts, exported beside it. `new Peers({ dht, keyPair, relayThrough })` holds the connections: `add(key)`, `remove(key)`, `set(keys)`, `keys`, `connections`, `connecting(key)`, `suspend()`, `resume()`, `'connection'` and `'disconnection'` events with the stream, and `'gone'` with the key once no connection to it is open or opening. `new Bridge({ stream, id, udx })` is one call's port over one open connection, `udx` the DHT's: `port`, `opened`, `signal({ type, sdp })`, `level(level)`, `close()`, and `'open'`, `'signal'`, `'level'` and `'close'` events. A release before `level` ignores it, as a channel ignores a message it does not declare. A connection carries up to 256 bridges, one per `id`.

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
