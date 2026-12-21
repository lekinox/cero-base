# Sharing

[Docs](README.md) · Previous: [Data](data.md) · Next: [Your devices](identity.md)

A **handle** is a shared space with its own data, members and encryption key, such as a `room`
from the [schema guide](schema.md#share-a-space-with-other-people). A **member** is a person in
it, on all their devices. To use your own identity on another device,
[link the device](identity.md#link-a-device).

## Open a handle

Pass `cero.open` exactly one selector.

| Goal                                               | Call                                            |
| -------------------------------------------------- | ----------------------------------------------- |
| Create a room you own                              | `await cero.open(me.room, { name: 'general' })` |
| Create an unnamed room                             | `await cero.open(me.room, { name: null })`      |
| Join someone else's room                           | `await cero.open(me.room, { invite })`          |
| Reopen a room from [your list](#list-your-handles) | `await cero.open(me.room, { id })`              |

**On the owner's device**, create the room and send the invite privately.

```js
const room = await cero.open(me.room, { name: 'general' })
const invite = await cero.invite(room)
```

**On the other person's device**, open it with their own `me` and the invite.

```js
const room = await cero.open(me.room, { invite })
await cero.put(room.messages, { text: 'Hello' })
```

An id not in your list gives `UNKNOWN`. An id of another handle type, a blank id or invite, a
second selector or a misspelled option gives `INVALID`.

## Invite someone

An invite is a string that lets whoever holds it join one handle.

```js
const invite = await cero.invite(room, { role: 'reader', ttl: '1d' })
```

| Option    | Default    | Meaning                                                                                                |
| --------- | ---------- | ------------------------------------------------------------------------------------------------------ |
| `role`    | `'member'` | The role the joiner gets, at most your own.                                                            |
| `ttl`     | never ends | How long it works: ms, or `'12h'`, `'2d'`.                                                             |
| `reuse`   | single use | `true` lets more than one person join, at most as `member`.                                            |
| `confirm` | `false`    | `true` makes each join wait for a member to accept it.                                                 |
| `data`    | `null`     | Bytes the joiner reads before joining. Unsigned: a hint, not proof.                                    |
| `to`      | anyone     | The id of the one member it lets in. Single use, never `confirm`.                                      |
| `from`    | none       | A handle you share with `to`, where the invite reaches them.                                           |
| `nearby`  | `false`    | `true` also [shows it to devices nearby](network.md#show-a-handle-to-nearby-devices). Needs `confirm`. |

Options that are not a plain object, an unknown role, a `ttl` that is not a duration, or `reuse`
above `member` throw `INVALID`. A role above your own throws `DENIED`. `cero.invite(me)` makes a
device invite: see [Link a device](identity.md#link-a-device).

```js
import b4a from 'b4a'
import { Invite } from '@cero-base/core/invite' // add @cero-base/core to your dependencies

const code = await cero.invite(room, { data: b4a.from('from ana') })
Invite.parse(code).data // on the joiner's side, before joining
```

Any device of a member who may invite (not a reader) answers joins while online. Cero reopens
handles with live invites at startup, so your app need not keep them open.

## Revoke an invite

```js
await cero.revoke(room, code) // true the first time, false afterwards
await cero.revoke(room, row.id) // or the id of its row in room.invites
```

Revoking needs the remove permission (admins and owners), or fails with `DENIED`. It also turns
away joins waiting on a `confirm` invite. An invite outlives the member who made it, until it is
revoked, expires or is used up.

## Invite someone you know

If you share a handle with someone, name them with `to` and that handle with `from`, and Cero
delivers the invite there.

```js
// plans and general are rooms you are in; ben is his row in general.members
await cero.invite(plans, { to: ben.id, from: general, ttl: '7d' })
```

When Ben's device opens `general`, Cero finds the invitation and joins `plans` for him. The
first call returns the invite string. A repeat through the same room for the same role returns
`null` once the invitation is there, while Ben is joining, or once he is a member. It keeps the
original invite, role and expiry.

| Option | Default    | Meaning                                                 |
| ------ | ---------- | ------------------------------------------------------- |
| `to`   | required   | Their member id.                                        |
| `from` | required   | The handle you share with them, where you can write.    |
| `role` | `'member'` | The role they get, at most your own.                    |
| `ttl`  | never ends | How long the invite stays open: ms, or `'12h'`, `'2d'`. |

Without invite permission in `plans` and write permission in `general`, or with a role above
your own, you get `DENIED`. Ben with no device in `general` gives `UNKNOWN`. A different role,
`confirm`, `reuse`, `data` or `from` on a device invite gives `INVALID`. A room at an older [app version](schema.md#a-handles-version) gives `UNSUPPORTED`.

Cero keeps the invitation on this device until delivered, even across restarts. An invite whose
invitation never reached `general` gives `INVALID` until delivery can be checked. To replace it,
revoke it and invite again. The invite is a row of `plans.invites`, and `cero.revoke` takes it
back with the remove permission:

```js
const { data: waiting } = await cero.get(plans.invites, { to: ben.id })
const { data: member } = await cero.get(plans.members, ben.id)
if (member?.status !== cero.STATUS.IN && waiting.length) await cero.revoke(plans, waiting[0].id)
```

Anyone but Ben who uses the invite gets `DENIED`, with `err.reason` `'denied'`.

- `plans` appears in Ben's list without his app deciding. `cero.leave` removes it.
- A removal in `plans` by an admin or the owner ends these invites, like every invite without
  `confirm`. Invite again.
- Without a [mirror](network.md#sync-through-a-mirror), Ben's device and one device in `plans`
  must be online together once.
- Give it a `ttl`. Until Ben comes, it stays open to every device he had when you made it, even
  one he removed since.
- With `to` alone, it lets in only Ben, and you send it to him yourself.

## Join a handle

Use the invite. If you already joined, `open` returns your room.

```js
try {
  const room = await cero.open(me.room, { invite })
  console.log('Joined', room.id)
} catch (err) {
  if (err.code === 'TIMEOUT') console.log('Still waiting for a member')
  else if (err.code === 'DENIED') console.log('Join declined', err.reason)
  else throw err
}
```

**After 30 seconds**, `open` rejects with `TIMEOUT`, but the join goes on across restarts. Watch
your room list to see when the keys arrive. Later denials and expiry reach `onerror`, the
`cero()` option.

```js
const { ASKING, JOINING, IN } = cero.STATUS
const rooms = cero.watch(me.room, { status: [ASKING, JOINING, IN] })
rooms.on('error', (err) => console.error(err.code))
rooms.on('data', ({ data }) => {
  for (const room of data) console.log(room.name, room.status === IN ? 'Ready' : 'Waiting')
})
```

| `cero.STATUS`        | Meaning                                  |
| -------------------- | ---------------------------------------- |
| `ASKING`             | Waiting for a member to answer.          |
| `JOINING`            | Keys received. This device is joining.   |
| `IN`                 | Ready to [reopen by id](#open-a-handle). |
| `DENIED` / `EXPIRED` | Check `reason`, or ask for a new invite. |

Call `rooms.destroy()` to stop watching. To stop **joining**, call
`await cero.cancel(me, invite)`. Any of your devices can cancel an `ASKING` or `JOINING` join with
any invite for that room. At startup, Cero cancels joins unfinished after two days.

<details>
<summary>Retries and refusals</summary>

- The same invite waits on the join under way. A new invite replaces it on all your devices, and the old `open` rejects with `CANCELLED` once the device that asked reconnects.
- After `NETWORK_ERROR`, retry `open`. Replace an invalid (`INVALID_INVITE`) or expired (`EXPIRED`) code.
- For `DENIED`, read `err.reason`. A member who declines can give one. Cero's own are `revoked`, `spent` (already used), `removed` (ended by a removal) and `denied` (meant for someone else).

</details>

## Confirm joins

Set `confirm: true` to review each join. Otherwise the invite lets people in on its own. Every
member sees requests, and members who may invite answer them.

```js
const invite = await cero.invite(room, { confirm: true })
const pending = cero.watch(room.requests, { status: cero.STATUS.ASKING })

for await (const { data } of pending) {
  for (const request of data) {
    if (await approve(request)) await cero.accept(room, request)
    else await cero.decline(room, request, { reason: 'Not now' })
  }
}
```

`approve` is your prompt. Show the requested `role`, and identify the person with
`hid.encode(request.identity)` from `hypercore-id-encoding`. The `ASKING` filter leaves out
accepted (`ADMITTED`) requests still on their way to the joiner.

The first answer from any device wins. Requests survive restarts.

| To handle              | Do this                                                |
| ---------------------- | ------------------------------------------------------ |
| A lower role           | `await cero.accept(room, request, { role: 'reader' })` |
| `UNKNOWN` or `EXPIRED` | Refresh the list. The request may already be settled.  |
| `NOT_WRITABLE`         | Ask a member who can write.                            |
| `INVALID` or `REFUSED` | Check the invite's role and your own permissions.      |

## Set roles

```js
// memberId: a member's id, which is me.id on their device
await cero.set(room.members, { id: memberId, role: 'admin' })
```

| Role     | Write | Invite | Assign | Remove |
| -------- | ----- | ------ | ------ | ------ |
| `owner`  | yes   | yes    | yes    | yes    |
| `admin`  | yes   | yes    | yes    | yes    |
| `member` | yes   | yes    | no     | no     |
| `reader` | no    | no     | no     | no     |

Admins and owners can change a lower-ranked member's role, up to their own rank. Other changes
fail with `REFUSED`. To check a permission in your UI, use `can(role, 'invite')` from
`@cero-base/core/utils`.

Every member, readers included, can edit their own `name` and `avatar`. In a room at an older
[app version](schema.md#a-handles-version), a reader's edit fails with `REFUSED` and
`sync('profile')` skips it.

## Check membership

```js
const { data: member } = await cero.get(room.members, memberId)
if (member?.status === cero.STATUS.IN) console.log(member.role)
if (member?.status === cero.STATUS.REMOVED) console.log(member.removedBy)
```

`cero.watch(room.members, memberId)` follows one person through leaving, removal and rejoining. A
current member has their usual fields plus `status: cero.STATUS.IN`. After a departure, the
result has only `id`, `status` and `removedBy`:

- `STATUS.LEFT`: they left on their own, and `removedBy` is `null`.
- `STATUS.REMOVED`: someone removed them, and `removedBy` is that member's id.

A `null` result means this device has no record yet, and membership may still be syncing. Wait
for a recorded departure before removing someone from a related room. A list of `room.members`
returns current members only.

## Remove a member

```js
await cero.del(room.members, memberId) // the member and every device of theirs
await cero.del(room.devices, deviceId) // one device, the member stays: an id from room.devices
```

Admins and owners can remove lower-ranked members. Removing someone of equal or higher rank fails
with `REFUSED`. The removed member sees `role: null` in `room.status`.

- **Coming back** after a removal needs a new invite. Older ones fail with `DENIED` and reason
  `removed`.
- **Other invitees** need new invites after any member or device removal. Cero ends invites
  without `confirm`, and unfinished joins made with them. Invites with `confirm`, and joins a
  member accepted, survive.

## Remove and rotate the key

Removing a member or device as an admin or owner
[rotates the key](how-it-works.md#encryption-and-key-rotation) before `cero.del` resolves. The
others get a new key, and the removed person can't read later writes.

```js
const { epoch } = await cero.rotate(room) // without removing anyone; epoch numbers the new key
```

Without the remove permission it fails with `REFUSED`, and inside `cero.tx` with `INVALID`.

## Leave a handle

| Goal                                        | Call                          |
| ------------------------------------------- | ----------------------------- |
| Close on this device and keep membership    | `await cero.close(room)`      |
| Leave on all your devices and drop the keys | `await cero.leave(room)`      |
| Dismiss an ended entry from your list       | `await cero.del(me.room, id)` |

If others remain, the last owner must promote someone first, or `leave` fails with `INVALID`.

```js
await cero.set(room.members, { id: memberId, role: 'owner' })
await cero.leave(room)
```

**Leaving** sets `cero.STATUS.LEAVING` until another device or a mirror stores the change. Then
the row disappears. If you're alone and nobody is waiting to join, it disappears at once. Cero
resumes unfinished leaves at startup and stops retrying after two days.

**Rejoining** with a new invite works as usual. After you leave on your own, an older or reusable
invite needs [approval](#confirm-joins). After a removal, only a new invite works.

<details>
<summary>When rows and watches disappear</summary>

- A `REMOVED` row names who removed you in `removedBy`. If a late join used an invite that a removal ended, it has a `reason` instead.
- `REMOVED`, `DENIED` and `EXPIRED` rows clear at startup after two days. `CANCELLED` can clear sooner, once the device that asked sees the cancellation.
- Deleting an `IN`, `LEAVING`, `ASKING` or `JOINING` row fails with `REFUSED`.
- Pair each `open` with a `close`. The last close stops the app's watches. When a UI page reloads, the worker releases its opens.
- Cero keeps the most recently used idle handles open (`handles.idle`, 16 by default). Extension watches run until the handle really closes. Leaving, a removal or `cero.close(me)` closes it at once.

</details>

## List your handles

```js
const { data: rooms } = await cero.get(me.room) // the rooms you are in
const { ASKING, JOINING, DENIED } = cero.STATUS
const { data: pending } = await cero.get(me.room, { status: [ASKING, JOINING] })
const { data: denied } = await cero.get(me.room, { status: DENIED })
const { data: row } = await cero.get(me.room, id)

await cero.activate(room) // the room on screen syncs first
```

A list defaults to `cero.STATUS.IN`. Pass another `status`, or several, to follow joins,
departures and removals. A lookup by id returns the row at any stage. `cero.watch(me.room)`
follows the list, and a joined room appears once you are in. Each row's `encryptionKey` is the
room's secret: never log it or send it anywhere. [Network](network.md) covers `cero.activate`.

## Next

- [Your devices](identity.md) to be the same member on every device.
- [Network](network.md) to sync through mirrors, over Bluetooth, and across many handles.
- [How it works](how-it-works.md) for what happens on join, removal and rotation.
