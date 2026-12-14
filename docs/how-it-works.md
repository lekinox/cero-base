# How it works

[Docs](README.md) · Previous: [Calls](calls.md) · Next: [API reference](api.md)

Each device is a peer. Peers exchange encrypted updates and check permissions
independently, without a central app server.

Watch `room.status` to tell whether a room is writable, suspended or waiting for an app update.

[Follow a message](#one-message-from-put-to-a-friends-watch) · [Joining](#joining-a-handle) · [Key rotation](#encryption-and-key-rotation) · [Conflicts](#offline-and-conflicts)

```js
// room from cero.open, as in the quickstart
for await (const { data } of cero.watch(room.status)) {
  console.log(data) // { role, writable, epoch, suspended, behind, version, nearby }
}
```

## The model

Your root (`me`) is a database shared by your own devices. Each room is a separate
database, called a **handle**, with its own members and encryption key.

Both `me` and `room` are **contexts**. A **ref** selects data in a context.
For example, `me.room` lists your rooms. Open one to read its `room.messages`.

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

1. **Check permissions.** Cero checks that your role allows you to write messages.
2. **Save locally.** Your device appends the message to its own log for this room.
   Each device writes to a separate log, encrypted with the room key.
3. **Sync.** Ana's phone can copy the log directly from your laptop, from a mirror
   while your laptop is offline, or over Bluetooth without internet access.
4. **Apply.** Each device processes the logs in the same order and checks permissions
   again. Ana's watch receives the new message in `data`.

## Joining a handle

Suppose you send Ana a [room invite](handles.md#invite-someone).

1. **Request.** Ana's device starts a log for the room. Its first entry is an encrypted
   join request. Two signatures prove that Ana has the invite and controls the keys
   associated with her log and reply address.
2. **Delivery.** Peers and mirrors copy the log. A member's device with the room open
   picks up the request.
3. **Approval.** Each device checks the signatures and invite record. An invite issued
   before Ana was removed cannot get her back in. With `confirm: true`, the request
   waits in `room.requests`. A member with invite permission can approve the requested
   role, grant a lower role or decline. The first decision applies everywhere.
4. **Keys.** After approval, devices with invite permission send the room keys directly
   and through mirrors. A single-use invite is consumed. Key delivery stops when Ana's
   device finishes joining, the invite expires or the request reaches 30 days.
5. **Membership.** Ana's device uses the keys to complete the join. Only then do Ana and
   her device become members. Her log can now accept writes if her role allows them.

**If the join fails**, a known invite that was revoked, spent or issued before a removal
returns `DENIED` with a reason. The room keeps revoked and spent invites until expiry so
it can explain the rejection. A device with removal permission clears expired invites.
An unknown invite gets no reply.

**If you already share a room**, use [a directed invite](handles.md#invite-someone-you-know).
Cero delivers the invite and keys through the shared room. Only Ana's devices can read
them. When one opens that room, it can join the new one through a peer or mirror without
waiting for a separate key delivery. Anyone else using the invite gets denied.

## Your devices and recovery

Your recovery phrase proves your identity. Each device gets its own signing key and
writes to its own log in the root and each room. The key derived from the phrase signs
the device's proof once. The device then signs writes with its own key.

- **Link a new device.** An existing device creates an invite. The new device requests
  access with its own key. Approving the request in `me.requests` signs that key and
  transfers the root keys. The linked device can open your rooms without the phrase.
- **Recover with a phrase.** The first device records the root address in a log that
  only the phrase can sign. The new device retrieves it from another device over the
  internet or Bluetooth, or from a mirror. It copies the root and registers its own
  log. Each room's row in the root carries the keys needed to open that room.
- **Remove a device.** The root excludes its log and rotates the key. Remaining devices
  propagate the removal to every existing room, opening rooms as needed. New rooms
  include the removal from their first write. The removed device and any device it
  links afterwards cannot register a new log.

Keep the whole data directory private. `storageKey` encrypts the seed and the device's
own key on disk. Database keys remain readable in that directory.
See [Your devices](identity.md) for the commands.

## Encryption and key rotation

Each room starts with its own key. Your root stores it, and members receive it when
they join. Mirrors and peers without the key see encrypted blocks.

**Rotation** creates a new key for future rows and files. Cero encrypts a copy for each
remaining device. Each rotation starts an **epoch**. Read `epoch` from `room.status`
to see the current number. Every block identifies its epoch, so devices can decrypt
blocks that arrive out of order.

| Event                                                                            | When the key changes                                                                                                                         |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| An owner or admin removes a member                                               | The removal and rotation are consecutive writes on that device. When `cero.del` resolves, its next write uses the new key.                   |
| A member leaves or removes their own device without permission to remove members | An owner or admin with the room open rotates the key after about half a second. If none is available, rotation waits for one to come online. |
| A device completes a join after missing a rotation                               | An owner or admin rotates again to include it.                                                                                               |
| A join was approved but is then declined, revoked or expires before completion   | Cero schedules a rotation just as it does when a member leaves.                                                                              |

An owner or admin can call `await cero.rotate(room)` to rotate immediately.

**What can members read?** A removed member sees the removal and their role becomes
`null`. They keep the history they already had keys for. They cannot read new epochs.
New members receive the keys for all epochs, including history before they joined.

A fully synced member can serve the history to others. With [mirrors](network.md#sync-through-a-mirror),
devices can keep partial copies and fetch missing blocks later.

## Offline and conflicts

A write is visible on the device that made it immediately. It syncs when a peer becomes
reachable. Every device calculates the same order for writes, preserving the order of
events each writer had already seen. A late write may cause devices to undo and replay
part of the log.

**Conflicts resolve per row.** Suppose you edit a note's title offline while Ana edits
its text. Each `set` merges fields with the local copy and writes a complete row.
The last row in the shared order wins. One edit can overwrite the other. A write ordered
after its author's removal is rejected everywhere.

[Hooks](data.md#react-to-writes) run on every device and can run again during replay.
Use the supplied `ctx` for reads. A clock or local app state can give different answers
on different devices.

## App versions

The [schema build](schema.md#change-a-schema-that-shipped) advances the version when
the stored format changes. The root and each room record their own version. Only an
owner's or admin's device can advance it.

- Devices write at the room's current version. Each write is applied using the version
  that produced it, preserving fields that older versions did not know about.
- If `behind` in `room.status` is nonzero, the app needs that version. It skips writes
  it cannot read and rejects local writes with `BEHIND`. After an update, it replays
  the log.
- Stored rows keep their original format. Grow the schema with compatible additions.
  When Cero changes how it applies writes, it replays them on the first open after
  the update.

## Next

- [API reference](api.md) for every verb and status field named here.
- [Errors](errors.md) for the codes a refused write or a join returns.
- [Sharing](handles.md) for invites, roles and removal as your app uses them.
