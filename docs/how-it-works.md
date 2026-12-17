# How it works

[Docs](README.md) · Previous: [Calls](calls.md) · Next: [API reference](api.md)

Each device is a **peer**: it keeps its own copy of your data, exchanges encrypted updates with
other peers and checks every write itself.

[Follow a message](#one-message-from-put-to-a-friends-watch) · [Joining](#joining-a-handle) · [Key rotation](#encryption-and-key-rotation) · [Conflicts](#offline-and-conflicts)

Watch `room.status` to see whether a room is writable, suspended or waiting for an app update.

```js
// room from cero.open, as in the quickstart
for await (const { data } of cero.watch(room.status)) {
  console.log(data) // { role, writable, epoch, suspended, behind, version, nearby }
}
```

## The model

Your root, `me`, is a database shared by your own devices. Each room is a separate database,
called a **handle**, with its own members and encryption key.

Both `me` and `room` are **contexts**. A **ref** selects data in a context. For example,
`me.room` lists your rooms. Open one to read its `room.messages`.

```mermaid
flowchart TD
  me["me<br/>root context · you, on every device"]
  me --> notes["me.notes<br/>ref"]
  me --> profile["me.profile<br/>ref"]
  me --> rooms["me.room<br/>ref · a row per room"]
  rooms -->|cero.open| room["room<br/>context · shared by invite"]
  room --> messages["room.messages<br/>ref"]
  room --> members["room.members<br/>ref, builtin"]
  notes --> r1["rows<br/>{ id, title, body }"]
  messages --> r2["rows<br/>{ id, text, createdBy, updatedBy }"]
```

## One message, from put to a friend's watch

```mermaid
%%{init: {'flowchart': {'wrappingWidth': 460, 'nodeSpacing': 30, 'rankSpacing': 40}}}%%
flowchart TB
  subgraph you["Your laptop"]
    put["cero.put(room.messages, { text: 'hi' })"]
    check["1 · your role in the room allows it"]
    log["2 · written to your own log, encrypted with the room's key"]
  end
  net(["3 · the internet, a mirror or Bluetooth carries your log"])
  subgraph ana["Ana's phone"]
    direction TB
    apply["4 · applied in the same order, your role checked again"]
    watch["cero.watch(room.messages) includes the message in data"]
  end
  put --> check --> log --> net --> ana
  apply --> watch
```

1. **Check.** Your device checks that your role lets you write messages.
2. **Save.** Your device adds the message to its own **log**, the list of writes it made in
   this room, encrypted with the room's key.
3. **Sync.** Ana's phone copies your log from your laptop, from a
   [mirror](network.md#sync-through-a-mirror) while your laptop is offline, or over Bluetooth
   with no internet.
4. **Apply.** Every device puts all the logs in the same order and checks permissions again.
   Ana's watch receives the new message in `data`.

## Joining a handle

Suppose you send Ana a [room invite](handles.md#invite-someone).

1. **Request.** Ana's device starts its own log for the room. Its first entry, an encrypted
   join request, proves that Ana holds the invite and controls her device's keys.
2. **Delivery.** Peers and mirrors pass her log along until a member's device with the room
   open picks up the request.
3. **Approval.** Each device checks the request against the invite. An invite issued before Ana
   was removed cannot bring her back. With `confirm: true`, the request waits in
   `room.requests`. A member allowed to invite can approve the requested role, grant a lower
   one or decline. The first decision applies everywhere.
4. **Keys.** After approval, devices allowed to invite send Ana the room keys, directly and
   through mirrors. A single-use invite is now spent. They stop when Ana's device finishes
   joining, the invite expires or the request is 30 days old.
5. **Membership.** Ana's device uses the keys to finish the join. Only then do Ana and her
   device become members, and she can write if her role allows.

**If the join fails** because the invite was revoked, spent or issued before a removal, Ana gets
`DENIED` with a reason. The room keeps revoked and spent invites until they expire, so it can
explain the refusal. A device allowed to remove members clears expired invites. An unknown
invite gets no reply.

**If you already share a room with Ana**, use [a directed invite](handles.md#invite-someone-you-know).
Cero delivers the invite and keys through the room you share, and only Ana's devices can read
them. When one of her devices opens that room, it can join the new one through any peer or
mirror. Anyone else who uses the invite is denied.

## Your devices and recovery

Your recovery phrase is your identity. Each device has its own key and its own log in your root
and in each room. The phrase approves each device once. After that, the device signs its writes
with its own key.

- **Link a new device.** An existing device creates an invite, and the new device asks to join
  with its own key. Approving the request in `me.requests` accepts that key and hands over the
  root's keys. The linked device can open your rooms without the phrase.
- **Recover with a phrase.** Your first device records where your root lives, in a place only
  the phrase can write to. A recovering device reads that record from another of your devices,
  over the internet or Bluetooth, or from a mirror. It copies the root and adds its own log.
  Each room's row in the root carries that room's keys.
- **Remove a device.** Your root stops accepting the device's log and rotates its own key. Your
  other devices carry the removal into every room, opening rooms as needed, and new rooms include
  it from the start. The removed device, and any device it links later, cannot add itself back.

Keep the whole data directory private. `storageKey` encrypts the seed and the device's own key on
disk, but room keys stay readable there. See [Your devices](identity.md) for the commands.

## Encryption and key rotation

Each room has its own key. Your root stores it, and members receive it when they join. Mirrors
and peers without it cannot read the data they hold.

**Rotation** gives a room a new key for future rows and files. Cero encrypts a copy of it for each
remaining device. Each rotation starts a new **epoch**, shown as `epoch` in `room.status`. Each
write records its epoch, so a device can decrypt writes that arrive out of order.

Cero rotates the key when:

- **An owner or admin removes a member.** The removal and the rotation are back-to-back writes on
  that device. When `cero.del` resolves, its next write uses the new key.
- **A member leaves**, or removes their own device without permission to remove members. An
  owner or admin with the room open rotates about half a second later. If none is online, the
  rotation waits for one.
- **A device finishes joining after missing a rotation.** An owner or admin rotates again to
  include it.
- **An approved join is declined, revoked or expires before it completes.** Cero rotates as it
  does when a member leaves.

An owner or admin can also rotate right away with `await cero.rotate(room)`.

**What can members read?** A removed member sees the removal, and their role becomes `null`.
They keep the history they already had keys for, but cannot read new epochs. New members receive
the keys for every epoch, including history from before they joined.

A member with the full history can serve it to others. With [mirrors](network.md#sync-through-a-mirror),
devices can keep part of it and fetch the rest later.

## Offline and conflicts

You can write offline: the write shows at once and syncs when a peer is reachable. Every device
works out the same order for all writes, and a write always comes after the writes its author had
seen. When a write arrives late, devices undo the writes ordered after it and **replay** them.

**Conflicts resolve per row.** Suppose you edit a note's title offline while Ana edits its text.
Each `set` merges fields into the local copy and writes the complete row. The row that comes last
in the shared order wins, so one edit can overwrite the other. A write ordered after its
author's removal is rejected everywhere.

[Hooks](data.md#react-to-writes) run on every device and can run again during a replay. Read
through the hook's `ctx`, not a clock or local app state, which can differ between devices.

## App versions

Devices in a room can run different releases of your app. The
[schema build](schema.md#change-a-schema-that-shipped) raises the app's version when the stored
format changes. Your root and each room record their own version, and only an owner's or
admin's device can raise it.

- Devices write at the room's version. Each write is applied with the version that wrote it, so
  fields an older release does not know are kept.
- If `behind` in `room.status` is not zero, this device needs that version. It skips writes it
  cannot read and rejects its own writes with `BEHIND`. After an update, it replays the writes it
  skipped.
- Stored rows keep their format, so grow the schema with compatible additions. When a Cero
  update changes how writes are applied, devices replay them on the first open after it.

## Next

- [API reference](api.md) for every verb and status field named here.
- [Errors](errors.md) for the codes a refused write or a join returns.
- [Sharing](handles.md) for invites, roles and removal in your app.
