# @cero-base/core

> [!IMPORTANT]
> This project is experimental. The API is subject to change and may break at any time.

Core provides ten primitives for building tools on [Pear](https://pears.com). Use them for tasks such as running a relay, pairing devices or serving a shared database. For an app, start with [Cero](https://www.npmjs.com/package/@cero-base/cero).

```sh
npm install @cero-base/core
```

## Try one primitive

Save this as `identity.mjs` and run `node identity.mjs`. It creates a fresh identity in memory,
signs a message and prints `true` when the signature is valid.

```js
import { Identity } from '@cero-base/core'

const identity = new Identity()
await identity.ready()
const message = new TextEncoder().encode('Hello')
const proof = identity.sign(message)
const signer = Identity.verify(proof, message, identity.publicKey)
console.log(Boolean(signer))
```

Most resources follow the same pattern. Create one with `new X({ … })`, wait for
`ready()` before using it and release it with `close()` in a `finally` block.
`Identity` holds no open resources. Push verification uses plain functions.

## Docs

- [Core primitives](https://github.com/lekinox/cero-base/blob/main/docs/core.md): each primitive with examples, and how Cero puts them together
- [Errors](https://github.com/lekinox/cero-base/blob/main/docs/errors.md): the stable codes a `CeroError` carries

## Exports

| Subpath                               | What it gives you                                                                                                                                          |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@cero-base/core`                     | Common resources, permissions, schema types and utilities. Import specialized modules by subpath.                                                          |
| `@cero-base/core/identity`            | `Identity`: a keypair from a seed. Signs, verifies, seals and names a discovery topic.                                                                     |
| `@cero-base/core/network`             | `Network` finds peers by topic and syncs data with them. `channelTopic` scopes a topic to a channel.                                                       |
| `@cero-base/core/database`            | `Database`: many writers, permissions checked on each device, hooks, key rotation                                                                          |
| `@cero-base/core/database/encryption` | `Keyring`, `EpochAutobee`, `blobEpochKey`, `loadEpochs`, `plainId`, `seal`, `opened`, `wraps`, `epochEntries`: the key epochs a `Database` rotates through |
| `@cero-base/core/mailbox`             | `Mailbox`: messages to an address, delivered directly or held by a mirror                                                                                  |
| `@cero-base/core/mailbox/keys`        | `keyPair` derives a mailbox keypair from a secret                                                                                                          |
| `@cero-base/core/pairing`             | `Pairing` admits new members and devices. `Pass` seals and opens access passes. `sealJoin` prepares a join.                                                |
| `@cero-base/core/invite`              | `Invite` reads an invite before joining. `STAMPED` identifies the stamped format.                                                                          |
| `@cero-base/core/storage`             | `Storage`: local tables on Hyperbee or RocksDB, for device-only data                                                                                       |
| `@cero-base/core/blobs`               | `Blobs`: encrypted bytes addressed by position, plus `encodeId` and `decodeId`                                                                             |
| `@cero-base/core/blobs/codec`         | `encodeId` and `decodeId` convert blob IDs. `checkType` and `servedType` handle content types.                                                             |
| `@cero-base/core/blobs/server`        | `FileServer`: a file ID served at a local URL                                                                                                              |
| `@cero-base/core/push`                | `topic`, `verify` and `decrypt` identify, verify and read push notifications                                                                               |
| `@cero-base/core/call`                | `Call`, `Peers` and `Bridge`: connections by key and a local UDP port per device for call media                                                            |
| `@cero-base/core/rpc`                 | `RPCServer`, `RPCClient`, `bindCodec`: a typed channel over any two-way stream                                                                             |
| `@cero-base/core/schema`              | `t`, `schema`: the field types and the wrapper a build takes                                                                                               |
| `@cero-base/core/utils`               | `STATUS`, permission constants and helpers for roles, queries, validation, keys, subscriptions and asynchronous work                                       |
| `@cero-base/core/errors`              | `CeroError`                                                                                                                                                |

Runs on Node and Bare, with TypeScript declarations.

## License

Apache-2.0
