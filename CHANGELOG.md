# Changelog

## 4.2.0 (2026-12-25)

### Public API

- Download a file: `cero.download(room.files, file)` brings every part of a file to this device
  and resolves with the file once all of it is here, at once if it already is. Use it to keep a
  file for offline or to know when a large one has arrived. It throws `TIMEOUT` when no reachable
  device gives the next part within 30 seconds, and the parts already fetched stay. Closing the
  handle ends a download that waits, with `CLOSED`. It works the same from a UI connected to the
  worker.

### Command line

- `@cero-base/cli`: the `cero` command releases a Pear app with several signers, who meet in a private
  room. See `packages/cli/README.md`.

### Performance

- Large rooms: after an update, a device allowed to rotate the key reads every member and device
  again only when a seat, the membership or the key changed, and opening a room reads its writers
  again only when one changed. The first page of members after an open can take longer, since the
  open no longer reads them all first.

### Fixes

- An announce answered by a node that sends no token fails and is tried again. Before, it ended the
  process with no error, most often as a device came back online.
- An app closed just after a room's key rotated carries the new key to its root when the room is
  next opened. Before, the root went without that key until the room rotated again.
- A message handled just as its listener stops is no longer handed to the next listener at the
  same address: the stop waits until the message is marked as handled.
- A pairing whose database closed under it no longer leaves reads unheld: under Node the process
  exited, and under Bare it reported an uncaught `CLOSED`. It came from the admission recheck
  after a key rotation.
- Closing your device while a rename still reaches a room closed here reports nothing to
  `onerror`.

### Tests

- The rooms scale check launches five times at each size instead of three, so two runs slowed by a
  pause of the machine no longer fail it.

## 4.1.0 (2026-12-21)

### Upgrade

- Rebuild the app's spec with this release. A spec built by 4.0 stops at start with
  `INVALID: rebuild the spec`: the device's local store gained a table. Stored data and the app's
  contract are unchanged.

### Public API

- Show a handle to the devices nearby: `cero.invite(room, { nearby: true, confirm: true })` also
  shows the invite to the devices linked over Bluetooth, and each row of `me.nearby` lists the
  `handles` that device shows, as `{ id, type, name, invite }`. A person in range asks to join with
  no code passed by hand, and a member accepts. See
  [Show a handle to nearby devices](docs/network.md#show-a-handle-to-nearby-devices).
- `nearby` needs `confirm: true` and is refused on a device invite. Revoking the invite, its `ttl`
  or its single use ends the showing; it comes back after a restart.
- Core: `net.attach(core, { priority })` sets how late a full mirror deletes a core.

### Network

- The identity's pointer core and root database are mirrored at priority 2, so a full mirror
  deletes them last.
- A device dials up to three quarters of `presence.connections`, never past 30, and leaves the rest
  for devices that dial in. The default stays 30 of 40.

### Fixes

- A cancelled join stops before it claims a seat.
- A device that joins again after an overlapping key rotation reads its own removal.
- A linked join and a recovery interrupted by a network outage go on once the network is back.

### Tools

- Each devtools stats sample carries `disk`, what the device's storage takes on disk by column
  family. The CLI line shows the total.

### Dependencies

- autobee 2.17.3, hyperjoin 1.5.3, hrpc 5 (bare-rpc 2), blind-peering 3.3, blind-peer 3.22,
  hypercore 11.43, hypercore-storage 3.6, hyperdb 7.0.1, hyperbee2 2.22.3, bare-bluetooth 0.6.11,
  Bare 1.40.2 and TypeScript 7.1.
- The relay service runs blind-relay 1.6.3. The desktop example runs pear-runtime 1.5.0 and
  Electron 45.8.2.

### Tests

- `npm test` runs the packages in one shared pool, on temporary RAM storage when available.
  `npm run test:disk` keeps a run on disk.

## 4.0.0 (2026-12-17)

### Public API

- Group startup settings under `identity.words` (12 or 24 words), `pairing.timeout` (milliseconds)
  and `handles.idle` (open handles). These replace `phraseWords`, `pairingTimeout` and
  `maxIdleOpen`. Zero waits indefinitely for pairing or closes unused handles immediately.
  Pass `bootstrap` directly even when it is undefined.
- Register [app operators](docs/operators.md) as a map at build and startup or as a module path
  at build time. Import `operators` from the generated client or in-process spec. One UI request
  runs the whole function in the worker. Operator names participate in the UI compatibility check
  without changing the stored schema. The chat examples use this for avatar uploads.
- Pass a plain object of `t` declarations to `build`. Remove the `schema()` wrapper.
  An extension can have `schema`, `setup` and `open`. A function alone registers setup.
  Use `sync('profile')` and `sync('handles')` for the bundled synchronization rules.
  Supply `{ extensions }` to both build and runtime for an array of live objects, or use
  `{ extensions: '../extensions.js' }` to have the worker load a module exporting `extensions`.
- Use `cero.open(me.room, { name })` to create, `{ id }` to reopen and `{ invite }` to join.
  Use `{ name: null }` for an unnamed room. Use `invite(room, { to, from })` to deliver a
  room invite through a shared room. Repeating an equivalent delivery returns `null`.
- Use `accept(room, request)` or `decline(room, request, { reason })` on a pending request.
  `cancel` withdraws your own pending join. `revoke` invalidates an invite you issued.
- Use `reveal(me)` for the recovery phrase and `switch(me, { phrase })` or `switch(me, { invite })`
  to replace the local identity. Keep the returned root. `close(me)` preserves the store,
  `leave(room)` leaves a room and `erase(me.device)` removes this device and its local data.
  A leave closes the old room before its id becomes available to a new join.
- Group writes with `cero.tx(ctx, fn)` in process or in the worker. The callback receives
  a batch. Partial edits to one row combine in order and reads see committed data.
- Combine `before` and `after` in `hook(ref, { before, after })`.
  Use `discover(me, true)` for Bluetooth. Read devices through `me.nearby`.
  Mail uses `derive`, `send` and `receive`. Import live push verification as `verify` from
  `@cero-base/cero/push`. Its closed-app `receive` still takes the data directory.
- Use `cero.calls.dial`, `mute`, `share`, `decline`, `leave` and `end`. Pass `null` to `share`
  to stop sharing. `leave(line)` disconnects only this device. `end(line)` ends the call
  for everyone. Read `line.call` and `line.peers` with `get` or `watch`. WebRTC media stays
  where it is captured. The worker forwards signaling and flags.

### Data and queries

- Single reads and row writes return `{ data }`. Missing rows give `{ data: null }`.
  Lists return `{ data, size, limit, offset, total }`. `total` can be `null` when a full
  page skips counting. Pass `total: true` for an exact count. `get` and `watch` share the
  same filters, pagination and ordering. Unknown filter names on declared rows reject.
  With `changes: true`, a watch also sends `reset` and `{ prev, next }` changes.
- Check `member?.status === cero.STATUS.IN` after reading or watching a member by id.
  A known departure returns `{ id, status, removedBy }`. A voluntary departure has
  `STATUS.LEFT` and `removedBy: null`. A removal has `STATUS.REMOVED` and the actor's id.
  An unknown id still returns `{ data: null }`. Lists contain only current members.
  You can edit a current member using the row you read. The computed status stays out of storage.
  Rename a custom `members.status` field, including one copied from a profile by `sync`.
  For example, use `availability` for a person's busy or away message.
- Use numeric `status` values and `STATUS` for handles, join requests, calls and call peers.
  Query one status or a list. `STATUS.CONNECTING` is zero. App rows opt in with `status: t.uint`.
  One distinct status uses the same index, order and totals whether passed alone or in
  a list. Indexed queries group consecutive statuses and skip gaps in up to eight reads.
  Results keep insertion order across groups and filter before pagination. Watches ignore
  edits outside the selected statuses. Reads and watches omit `undefined` options, including over IPC.
  `me.status` and `room.status` still report the device's current capabilities.
- Shared app collections store `createdBy` and `updatedBy` from the authenticated writer.
  Creation time, creator and index survive edits and overwrites. Local collections omit the
  actors. Timestamps use milliseconds. Use `removedBy` on handles, `expiresAt` on invites
  and requests, `endedAt` on calls, `callId`, `memberId` and `seenAt` on participants,
  and `rungBy`, `rungAt` and `expiresAt` on incoming rings.
- Files keep `memberId` as uploader. Declare extra fields with `t.extend` on `files` or
  `metadata: t.json` on an app row. Passing a resolved file back to `set` preserves its
  reference. Editing file metadata preserves the uploader, id and bytes.
- Read stored fields directly. Status queries on call history use an index ordered by
  `status` and insertion order. A rename keeps the handle's current lifecycle status.
  Reading a local call control or the current call looks up the device by ID. Listing
  peers still reads the participants and excludes stale entries. Push notifications subscribe
  to network resume only while a write is waiting. Multiple queued writes send the latest
  block once. Device sync and push verification reject incomplete lists of writer keys.
- A single named `profile` and an action named `add-profile` can coexist. The action
  keeps its own fields and apply events even when `t.later` holds back a field on the
  single. Rebuild your 4.x spec to pick up the new apply rules. Existing field positions
  and route IDs are preserved when you rebuild. Conflicting writes now report the
  duplicate route by name in either declaration order.
- Rooms can store their own `nearby`, `topics` and `logs` collections independently of
  the live refs on the root.
- File hooks run on the underlying database and can write related rows in the same
  transaction. Registering a hook on a local or live ref or on a handle itself throws
  `INVALID`. Removing a hook twice leaves other registrations of the same function intact.
- `send` and `receive` accept a room or the root identity. Both use the same device mailbox
  and sender identity. The extensions entry exports `HookContext`, `Context`, `Ref`, `Row`,
  `SingleResult`, `ListResult` and `Line` for TypeScript.
- Cero and Core use Hypercore 11.42.0, Hypercore Storage 3.5.0 and updated Bare
  filesystem and crypto modules. Core uses Hyperbee2 2.22.1 and Autobee 2.16.2.
- Core uses one `blind-peering` 3 tracker per Autobee for its writers, bootstrap and views.
  This removes separate view sessions and duplicate registrations. A new room mirrors
  from its first write, and a second device can seed a fresh mirror after reopening.
  Room pushes use the same two closest mirrors as replication. Mail still uses every
  specified mirror. Connections omit optional OS and client version information.
- A mirror client first opened for mail while the network is suspended waits for resume.
  Leaving a topic releases its store even if discovery fails to close.
- Deploy the [push gateway](services/push/README.md) on its own from `services/push`.
  The mirror's optional `push` profile builds the same image and keeps its existing credential
  paths and storage volume. Direct Docker builds should use `services/push` as the build context.
- The desktop and mobile examples declare `events` directly. The desktop build no longer
  installs the Node polyfill plugin. The mobile example uses Expo 58.1.3 with its matching
  React Native version. The workspace pins a patched `minimatch` for Expo fingerprinting.
- Core rejects fast-forward views applied under a different build or set of rules before
  adopting them. This avoids replaying the same history each time a room reopens.
  Status reads wait for a rebuild to finish.
- Opening or inspecting an outdated generated spec fails with `INVALID` and a rebuild
  instruction before Cero opens the store.
- Closing a room while a second Pulse notification is waiting saves it for delivery after restart.
  A newer notification also triggers a sync when a room is closing or idle in the cache.
- Import `keyPair` from `@cero-base/core/mailbox/keys` to derive the same mailbox keys
  in a UI without loading the native storage stack.
- New and resumed inbox messages share the same delivery path. A restart still preserves
  cores the device already owned and keeps unhandled messages available for retry.

### Core performance and data integrity

- `Database` manages Autobee through a private `Replica`. Hyperjoin remains the network's
  `Replicator`. Opening a database releases its sessions if writer setup or key loading fails.
  The caller receives the original error and can retry with the same store.
- Replay decodes plaintext joins and cancellations once. It still rejects other plaintext
  operations. Handle edits reuse the row read for lifecycle checks. Reads and watches
  share the same index selection and pagination rules.
- Within `db.tx`, later partial edits preserve earlier fields on the same row, including
  writes started together. Local storage rolls back failed flushes so a later write
  cannot accidentally commit a failed change. Slow watchers coalesce pending snapshots.
- Database, Identity, Mailbox, Call, Blobs and RPC copy keys or payloads they keep. Reusing a
  public key buffer for another peer refreshes the cached identity and encryption keys.
  Failed blob opens release their sessions. Concurrent purges of the same core share work.
- Pairing checks the encoded pass size without encrypting a throwaway invite. Epoch
  lookup avoids repeated scans during key import and avoids building a full keyring
  for each push. Push verification waits for pending topic and writer updates. If a
  refresh fails, the app receives the error and later verification reads the committed
  writer list. Bundlers keep the epoch decryption code when importing only the push module.

### Worker and diagnostics

- Import `serve` from `./spec/worker.js` and `cero` from `./spec/client.js`. Replace
  `connect` with `cero(ipc, options)`. Reuse one pipe for `cero.peek(ipc)`, startup and
  retries. `peek` returns `null` for an empty store, otherwise a `SETUP` value.
  The worker checks the client's spec before setup. Pending tasks are private device data,
  hidden from the UI like the other internal tables.
- Failed calls reject in the UI. Watch failures reach the stream and background errors
  reach `onerror`. IPC preserves `message`, `stack`, `level` and available `code`, `reason`,
  `rule` and `fatal` fields. Keep these details private. Catch startup failures in the
  app and monitor worker exits even before IPC is available.
- The chat examples use `err.rule` to explain invalid recovery phrases and blocked
  last-owner departures without exposing private error details. Desktop chat reads
  member avatars from resolved file references and no longer watches every room file.
- Mobile chat reads the storage path without dropping a queued `peek` request, fixing
  a startup hang on Android. It registers new devices with `isMobile: true`. Room actions
  wrap on narrow screens and the message field stays above the keyboard. Rebuild the
  native app when the Bare runtime or its native addons change.
- Use `LOGS.INFO`, `LOGS.WARN`, `LOGS.ERROR` and `LOGS.CRITICAL` with the optional `onlog` callback.
  Set `logs` to a positive count to enable `get(me.logs, query)` and `watch(me.logs, query)`,
  including over IPC. History is bounded, memory-only and disabled by default.
  Structured events omit raw messages, stacks, keys, identifiers and row contents.
  Apps choose where to send or persist them. See [Errors](docs/errors.md).

## 3.11.1 (2026-12-12)

### Performance

- reuse search results, watched filters and page totals in Core and Cero (#143)

## 3.11.0 (2026-12-12)

### Refactoring

- names by the code-style conventions (#142)
- contexts, operators and tasks (#139)

### Performance

- batch Hyperjoin refreshes and streamline Core and Cero watches (#141)
- speed up filtered reads and watch updates in Core and Cero (#140)

## 3.10.0 (2026-12-11)

### Bug Fixes

- a cancel for a join let in (#138)
- limits on waits (#137)
- leaves nobody holds (#136)
- deterministic tests (#135)

## 3.9.0 (2026-12-10)

### Refactoring

- one constructor shape in core (#134)

### Performance

- a live list costs what changed (#133)
- a write reads its view half as often (#131)

### Other

- 🚀 deps: the latest releases, the examples' included (#132)

## 3.8.3 (2026-12-07)

### Bug Fixes

- a file first written in a tx is closed with its handle (#130)
- a non-admin device lands on the admin's state (#124)
- the last write goes out before a suspend (#119)
- no crash when a peer asks for a message's core as it is erased (#116)

### Refactoring

- a handle's files as a class (#127)
- the handle file split by concern (#125)

### Performance

- a 4 MB write buffer a store (#117)

### Chores

- checks for exports, Bare's globals and scale (#128)
- purge stays internal, corestore pinned (#122)

### Other

- 🚀 revert: the handle split and the files class (#129)
- 🚀 test: rooms and members benchmarks (#123)
- build(deps): bump actions/setup-node from 7.1.0 to 7.2.0 (#120)

## 3.8.2 (2026-12-03)

### Other

- 🚀 deps: the examples' releases, and hyperbee out of Core
- 🚀 deps: the minor releases (#114)

## 3.8.1 (2026-12-02)

### Bug Fixes

- the version a landing reads is fetched before the view lands (#112)

### Other

- 🚀 test: a silent connection's drop is counted from its last packet (#113)

## 3.8.0 (2026-12-02)

### Bug Fixes

- no crash holding a room as its view is applied again (#110)

### Other

- 🚀 ci: faster checks and release (#111)
- 🚀 test: join tests wait for the second device (#109)
- 🚀 deps: expo-bare-kit 0.4.0 in the mobile example (#108)
- 🚀 deps: hyperdb 7.0.0 (#107)
- 🚀 deps: autobee 2.16.0 (#106)
- 🚀 deps: the patch and minor releases (#105)

## 3.7.0 (2026-12-01)

### Features

- each device on a call says how loud it speaks (#103)

### Bug Fixes

- a level on a call reaches the app as it arrives (#104)
- a close names the step it waits on, apply reads less (#101)
- an admin's device upgrades a room, a key sealed to a waiting seat owes no other, a call dials at once (#102)

## 3.6.2 (2026-11-30)

### Bug Fixes

- the mirror's gateway key comes from the environment (#100)
- an invite that runs out between the check and the next wake is still dropped (#99)

### Chores

- every dependency on its latest release (#98)

## 3.6.1 (2026-11-30)

### Bug Fixes

- a call's connection that never completes starts over, a lane off at the dial shows muted, a closed line leaves no timer (#96)

## 3.6.0 (2026-11-29)

### Features

- calls, in the handles of an app that lists them (#93)
- pulse, a service and an extension that wake the rooms a device keeps closed (#91)

### Bug Fixes

- a shared screen is taken down from any side of a line (#95)
- the push worker on react-native-bare-kit 0.17 (#94)
- pulse on React Native, the mirror's push gateway, the mailbox erase (#92)
- rooms past the network budget stay reachable (#90)

## 3.5.0 (2026-11-27)

### Bug Fixes

- no uncaught rejection from a write queued on a closing database (#89)
- an app closed as a rotation is carried to the root reports no error (#88)

### Other

- 🚀 test: the leave test allows an update that lands before the leaving (#87)
- network: hyperjoin replaces hyperswarm (#5)

## 3.4.1 (2026-11-22)

### Bug Fixes

- a row read and written back is not refused for a field its handle does not have yet (#86)

## 3.4.0 (2026-11-19)

### Other

- 🚀 deps: autobee 2.14, bare 1.38 and the rest on their latest releases (#85)

## 3.3.1 (2026-11-19)

### Bug Fixes

- a view applied again keeps what the others wrote (#84)

## 3.3.0 (2026-11-15)

### Features

- cero.invite({ to, from }) replaces cero.seat (#83)

## 3.2.0 (2026-11-14)

### Bug Fixes

- one close listener a room, and no error from one that closed
- a seat into a room at the previous version
- seats after a removal, a revoke or a rotation (#82)

## 3.1.0 (2026-11-13)

### Features

- cero.seat (#77)

### Bug Fixes

- keep the writer a join came in on (#81)
- one seat at a time (#80)
- seat follow-ups (#79)
- a seat's pass lives in a collection named seats, so an app keeps passes as its own noun (#78)

### Other

- 🚀 test: avatar e2e (#76)

## 3.0.1 (2026-11-13)

### Bug Fixes

- an invite asked while a join of the same room enters waits on that join, and a removal heard at close reports nothing (#74)

### Documentation

- the cero skill says what 3.0.0 does: room lists, cancel and the latest ask, revoke by row id, recovery waits and peek, naming and removing devices (#73)

### Other

- 🚀 test: compat tests the release below this one, so main is green after a release and 3.0.1 can ship (#75)

## 3.0.0 (2026-11-12)

### Features

- end-to-end tests of the chat examples, and the fixes they found: rooms you are in, ended rows, cancelled joins, device removal, renames (#71)
- handles nobody holds stay open up to a count, keepOpen, and one more closes the least recently used (#62)
- a database keeps its version in its log, so no member's update blocks the others, and t.later holds a thing back (#57)

### Bug Fixes

- a removal reaches every room, the latest ask stands, and an upgrade keeps its rooms and joins (#72)
- joins, invites, keys and devices in the log, joins on the row, a lock around link and restore; deps (#69)
- a write cut by its database's close rejects CLOSED before its seed is hashed, where Bare 1.37 ended the process (#68)
- a message an inbox was reading as it closed is handed to the inbox still open at its address, where it was lost when its block landed after the close (#67)
- closing the root stops a link or a restore that still waits, and waits for one already taking its place (#61)
- a message stored as the app is killed is handed over at the next start (#59)
- the write key is the newest landed rotation whose secret meets its commitment (#53)
- a block that is not encrypted carries only a join, a message is delivered once stored, a join rejects made-up keys, and a link killed at the end resumes (#52)
- a write through a finished tx is refused, me.topics and me.joins read by id, a file is keyed by its row, and holds nobody takes are given back (#51)
- the release script finishes a partial publish and stages by path; the examples run only their own worker and keep keys out of backups and off the command line (#50)
- devtools: the tap masks single rows, watch changes and epochs, drops a large frame before its token, and stats lists the open cores (#49)
- build: a collection, a single or an action removed from a shipped schema is refused (#48)
- build: a route added to a shipped spec takes a free id, and a required field added to a shipped type is refused (#46)
- what a database skipped is read before its first boot, a rebuild closes the log before it wipes its record, and the view's marker is written after (#45)
- a key rotation its close cut short is done at the next open, and a handle's background errors reach onerror (#44)
- a batch that changes no row wakes no watcher, what a hook wrote in a refused batch neither, and an op that landed still ranks its database (#43)
- a closing inbox hands nothing over, inboxes at one address take turns as one closes, and no room opens on a closing root (#42)
- a push only from who may write, and an inbox that keeps only what it validated (#41)
- apply: what a refused batch taught, file ids, hook ids and times, a view rebuilt under new rules (contract 3) (#40)
- the build refuses what corrupts stored rows or shadows Cero; every app's contract rises once (#39)
- device link expiry, the version gate, RPC handler errors and close while suspended, with no wire or stored change (#38)

### Performance

- a change of who may write to a handle wakes no topics watch, which shows no writers (#64)
- a push is verified from its own handle's topics row, a topic read by its id reads one row, and the topics watch wakes only when a topics row changed (#63)
- an invite to a room this device is in opens it from its one row, where a join read every handle (#60)
- a launch reads only the handles that changed since the last one, and a handle's change writes its own topics row (#58)
- a full list scans and sorts, a page's total counts the collection, and a search filters before it sorts (#54)

### Documentation

- a key change is called a rotation everywhere: guides, comments and test names (#47)

### Chores

- npm run outdated lists what is behind its latest release, by folder (#55)

### Other

- 🚀 test: what a device does with one handle costs the same however many it holds, by count in the suite and by the clock in npm run test:capacity (#66)
- 🚀 test: the RPC verbs test builds its stray invite at an address that can be sealed to (#65)
- 🚀 deps: bare 1.37, hypercore, compact-encoding, protomux, blind-peering and blind-push on their latest releases (#56)

## 2.12.0 (2026-11-09)

### Features

- cero.removed(room, id) says whether a member was taken out or left, from the record the handle keeps

### Bug Fixes

- a pairing closed while it syncs arms no expiry timer, so nothing keeps the process alive
- a member's own writes never carry its view of its rank, and the same profile mirrors no op

## 2.11.0 (2026-11-08)

### Bug Fixes

- mirroring stops before any database closes, so blind peering never reads a closed storage
- restore and link build the new identity beside the old and swap only once it opens; a killed swap settles on the next launch
- leaving first does not dodge a removal
- handles are held, not owned; leaving is not a removal; a send racing close fails as closing

### Other

- 🧪 test: the packages test one at a time and core's network timings run alone, so load never fails a timing
- 🚀 deps: autobee 2.13.3; a failed background remap reaches onerror
- 🚀 deps: every package, example and service on the latest releases
- relay: refuse self-pairing; idle timer follows real link traffic
- relay: per-IP unpaired cap, /64 grouping, link cap and idle timeout
- relay: raise MAX_PER_IP default to 256 for carrier-grade NAT
- services: add blind-relay with abuse caps; publish UDP ports for mirror and relay

## 2.10.0 (2026-11-02)

### Features

- the address key pair
- blind relays only when needed

## 2.9.0 (2026-10-30)

### Other

- 🚀 mail: cero.send and cero.inbox, a value signed for an address; keep false erases a message on both ends once it is done with (#36)
- 🚀 deps: every package and example on the latest releases (#35)

## 2.8.0 (2026-10-29)

### Documentation

- the show handler, who sends a push and who runs what (#23)

### Other

- 🚀 network: a connection is silent when nothing arrived since it was added, not since zero (#34)
- 🚀 database: a device behind a newer app reads but does not write, so a stale set never overwrites what it never saw (#27)
- 🚀 build: a release that changes what a write means raises the app's contract on its next build (#25)
- 🚀 invite: an address nothing can be sealed to is refused at create and parse, before any join is written (#33)
- query: search never looks at ids (#32)
- 🚀 handle: cero.invite resolves once the row that reopens the handle at boot is written (#31)
- 🚀 test: chat-terminal pairs over a 4-node testnet, the size hyperdht's NAT check needs (#30)
- 🚀 test: this release opens a store the previous published one wrote and shares a room with it (#26)
- 🚀 database: a view whose definition grew since it was built fills from the log on open (#24)
- 🚀 database: writable flips once the view holds this device, not inside the apply that admits it (#29)
- 🚀 push: the worklet opens the block a push carries and hands show the row (#22)
- 🚀 chat-mobile: a device invite from a link fills the field; linking replaces the identity, so the user taps for it (#21)
- 🚀 test: the removal's own re-key is epoch 1; a rotation of ours raced it on slow runners (#20)

## 2.7.0 (2026-10-27)

### Other

- 🚀 identity: cero.link(me, invite), a device links from an app already open; the examples offer it (#19)
- 🚀 deps: the examples on current releases (#16)
- 🚀 build: a field keeps the slot its spec gave it, so a new one never shifts an extension's (#17)

## 2.6.0 (2026-10-27)

### Bug Fixes

- a silent peer is one that sent no data, so an ack alone does not keep its connection (#11)

### Other

- 🚀 identity: link a device by invite, no phrase; a removed device key stays out (#15)
- identity: device keys (#12)
- database: an app's rule may decide who removes a member or changes her rank (#14)
- 🚀 push: a flag on the ref; the app's worklet says what to show (#10)

## 2.5.0 (2026-10-25)

### Bug Fixes

- a held writer wakes the room: the hold puts other devices' writers in the bee's wakeup group

### Other

- 🚀 test: the frozen peer says nothing, so the drop test asserts what it claims
- 🚀 push: blind push notifications
- 🚀 deps: the Holepunch stack to latest
- build(deps): bump actions/setup-node from 7.0.0 to 7.1.0

## 2.4.1 (2026-10-04)

### Bug Fixes

- one contract for the app, stamped by every database, raised only by stored data

### Documentation

- operators are where business logic goes; profileSync copies only name and its fields

### Other

- 🚀 test: the expired-accept case waits for the clock, not the joiner's timer

## 2.4.0 (2026-10-01)

### Features

- Bluetooth is only a transport: always there, the app turns the radio on

### Bug Fixes

- the audit's bugs, phrase recovery, explicit keys, specs back to contract 1

### Refactoring

- one RPC command for every verb
- one replication path: every connection replicates the network's store
- join requests are their rows, answered by id
- one way to seat a device; the root requires its device store

### Documentation

- the testing reference recovers with { phrase }
- singles and collections explained side by side; quickstarts that run as written
- the word is handle, not room; me and every handle are contexts

### Other

- 🚀 deps: bare-bluetooth 0.5.1, bare-bluetooth-android 0.9.2, blind-peering 2.10, hyperdb 6.10, brittle 4.3

## 2.3.4 (2026-09-29)

### Other

- 🚀 deps: bare 1.34 and the latest Bare modules; chat-mobile builds on React Native 0.86.3
- 🚀 deps: autobee 2.12.1, ble-swarm 2.3.4 with bare-bluetooth 0.5, corestore 7.13
- 🚀 test: one testnet per test in Core's pairing, network and blobs tests

## 2.3.3 (2026-09-27)

### Bug Fixes

- a local write caught by a close lands or rejects CLOSED
- epochs delivered at a join are kept, so a readmitted member reopens its room
- a join the room turns away is answered DENIED with why: removed, revoked or spent
- closing ends every watch cleanly, and an open in flight rejects CLOSED; an interrupted join resumes

### Other

- 🚀 test: the outage test waits longer for its setup under load

## 2.3.2 (2026-09-26)

### Chores

- bare-fs 4.8.2, react-native-bare-kit 0.15.6
- autobee 2.12.0

## 2.3.1 (2026-09-26)

### Bug Fixes

- both cero facades type their verbs, and the verbs take a UI's contexts
- the hook guard covers only a hook's own run, so work beside a waiting hook is not refused

## 2.3.0 (2026-09-26)

### Features

- every act is a cero verb, joins confirmed through request.accept, docs rewritten
- a join rides in the joiner's own core, apply admits it
- a rank above member is handed out once
- a device serves its rooms' invites whenever it is online
- invites carry no mirrors, each side uses the app's own
- mailbox pairing replaces blind-pairing

### Bug Fixes

- a joiner admitted but gone is removed at its invite's expiry, even while a device offers its keys
- the audit's bugs, test first; members hold what they skip, faster reconnects, Bluetooth on device keys
- an invite reaching its expiry on the timer's own millisecond is still dropped
- rotation on autobee 2.11.1, a removed member needs a newer invite
- joins link their invite, members come in only through a join
- invites are sealed for later inviters too
- a sealed-out device re-keys, revoking an invite is rank-capped
- invite secrets sealed to inviters, genesis from autobee
- a device seats only itself
- every record type keeps its rank rule
- roles change by rank only, writers stay with their member
- a knock delivered again admits nobody twice
- reader joins, a closed mailbox stops a join, never-online-together test

### Refactoring

- pairing keeps one map of served invites, each with its inbox

### Performance

- the server boots cero when it opens, not on the first init

### Documentation

- the identity example shows the phrase round trip

### Chores

- autobee 2.11.8
- autobee 2.11.4, ble-swarm 2.3.2, npm 12.1.0, vite 8.3.1, expo 57.0.25
- a comment still named autobee-encryption
- autobee 2.10.1, corestore 7.12.6, hyperswarm 4.17.2, electron 44.4.5

### Other

- 🚀 test: shared helpers — ceroOpen, openHandle, withRole, waitFor; the owner revokes a device once its claim reached it
- 🚀 test: one makePeer helper for a database on its own network, apply() for an op as a given writer
- 🚀 examples: a reloaded desktop window no longer offers setup again
- 🚀 examples: mobile settings reveal the recovery phrase on demand
- 🚀 examples: a join nobody answered yet waits instead of failing

## 2.2.1 (2026-09-18)

### Documentation

- background errors in the errors guide

### Chores

- bare 1.33.5, blind-peering 2.9.5, bare-bluetooth-android 0.6.2, example deps
- autobee 2.10.0

## 2.2.0 (2026-09-18)

### Bug Fixes

- background errors reach the app, close never leaks the lock

### Chores

- latest deps, autobee 2.9.6

## 2.1.8 (2026-09-13)

### Bug Fixes

- pin autobee 2.7.2, 2.7.3 has no tarball

### Performance

- core and cero run four test files at a time

### Chores

- b4a 1.9.0

## 2.1.7 (2026-09-13)

### Bug Fixes

- smoke gate reads npm 12's pack report

### Chores

- autobee 2.7.2

## 2.1.6 (2026-09-11)

### Bug Fixes

- mirror a bee's view cores by hand

### Other

- Bump deps

## 2.1.5 (2026-09-11)

### Chores

- autobee 2.7.0, compact-encoding 3.5.0

## 2.1.4 (2026-09-08)

### Bug Fixes

- a hook on a single ref also guards its del

## 2.1.3 (2026-09-08)

### Chores

- autobee 2.2.2, a writer swap and a racing add no longer track one core twice

## 2.1.2 (2026-09-07)

### Documentation

- rpc is the seventh core primitive

### Chores

- autobee 2.2.1, ids in their own module, admission tags without a version
- the plugin's per-directory CLAUDE.md stubs stay out of git and npm

## 2.1.1 (2026-09-07)

### Bug Fixes

- a write waits for the drain that admitted it
- a reloaded UI re-attaches to its worker

### Chores

- release pushes its own tag only

## 2.1.0 (2026-09-07)

### Features

- extensions and operators named once at build
- rank swarm presence by last update
- hooks and routes run at apply on every peer

### Refactoring

- update and apply events, total replaces count

### Chores

- smoke skips emitted imports, changelog reads past the emoji
- autobee 2.1.1
