# @cero-base/core

> [!IMPORTANT]
> This project is experimental. The API is subject to change and may break at any time.

Core provides ten primitives for building tools on [Pear](https://pears.com). Use the modules you need for tasks such as running a relay, pairing devices or serving a replicated database. For an app, start with [Cero](https://www.npmjs.com/package/@cero-base/cero).

```sh
npm install @cero-base/core
```

```js
import { Identity, Network, Database } from '@cero-base/core'
```

Construct a resource with `new X({ … })`, open it with `await x.ready()` and release it with `await x.close()`. Push verification uses standalone functions.

## Docs

- [Core primitives](https://github.com/lekinox/cero-base/blob/main/docs/core.md): each primitive with examples, and how Cero puts them together
- [Errors](https://github.com/lekinox/cero-base/blob/main/docs/errors.md): the stable codes a `CeroError` carries

## Exports

| Subpath                               | What it gives you                                                                                                                                                                                      |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@cero-base/core`                     | The exports below except `/database/encryption`, `/blobs/server`, `/mailbox/keys`, `/call` and `/push`                                                                                                 |
| `@cero-base/core/identity`            | `Identity`: a keypair from a seed; signs, verifies, seals, names a swarm topic                                                                                                                         |
| `@cero-base/core/network`             | `Network`: Hyperjoin plus wakeup, one discovery session per topic; `channelTopic`                                                                                                                      |
| `@cero-base/core/database`            | `Database`: multi-writer, permissions checked at apply, hooks, key rotation                                                                                                                            |
| `@cero-base/core/database/encryption` | `Keyring`, `EpochAutobee`, `blobEpochKey`, `loadEpochs`, `plainId`, `seal`, `opened`, `wraps`, `epochEntries`: the key epochs a `Database` rotates through                                             |
| `@cero-base/core/mailbox`             | `Mailbox`: messages to an address, delivered directly or held by a mirror                                                                                                                              |
| `@cero-base/core/mailbox/keys`        | `keyPair` derives a mailbox keypair from a secret                                                                                                                                                      |
| `@cero-base/core/pairing`             | `Pairing`: invites into a database, joins admitted at apply; `sealJoin`                                                                                                                                |
| `@cero-base/core/invite`              | `Invite`: parse an invite string, read its `data` before joining                                                                                                                                       |
| `@cero-base/core/storage`             | `Storage`: local tables on Hyperbee or RocksDB, for device-only data                                                                                                                                   |
| `@cero-base/core/blobs`               | `Blobs`: bytes in a Hyperblobs core, addressed by position, encrypted; `encodeId`, `decodeId`                                                                                                          |
| `@cero-base/core/blobs/codec`         | `encodeId`, `decodeId`: a core key, blob id and type as one string                                                                                                                                     |
| `@cero-base/core/blobs/server`        | `FileServer`: a file id served at a local url                                                                                                                                                          |
| `@cero-base/core/push`                | `topic`, `verify` and `decrypt` identify, verify and read push notifications                                                                                                                           |
| `@cero-base/core/call`                | `Call`, `Peers`, `Bridge`: connections by key and a local UDP port per device for a call's media                                                                                                       |
| `@cero-base/core/rpc`                 | `RPCServer`, `RPCClient`, `bindCodec`: a typed channel over any duplex stream                                                                                                                          |
| `@cero-base/core/schema`              | `t`, `schema`: the field types and the wrapper a build takes                                                                                                                                           |
| `@cero-base/core/utils`               | `STATUS`, `WRITE`, `INVITE`, `ASSIGN`, `REMOVE`, `can`, `grants`, `outranks`, `isRank`, `filter`, `searchHit`, `onAbort`, `subscribe`, `admission`, `joining`, `checkFields`, `checkRequired`, `stamp` |
| `@cero-base/core/errors`              | `CeroError`                                                                                                                                                                                            |

Runs on Node and Bare, with TypeScript declarations.

## License

Apache-2.0
