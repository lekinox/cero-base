# Sharing

[Docs](README.md) · Previous: [Data](data.md) · Next: [Your devices](identity.md)

A **handle** is a shared space with its own data, members and encryption key.
This guide uses the [quickstart](quickstart.md) room. Use a room invite to add a person.
To use your own identity on another device, [link the device](identity.md#link-a-device).

## Open a handle

Choose exactly one selector for `cero.open`.

| Goal                         | Call                                            |
| ---------------------------- | ----------------------------------------------- |
| Create a room you own        | `await cero.open(me.room, { name: 'general' })` |
| Create an unnamed room       | `await cero.open(me.room, { name: null })`      |
| Join someone else's room     | `await cero.open(me.room, { invite })`          |
| Reopen a room from your list | `await cero.open(me.room, { id })`              |

**On the owner's device**, create the room and send the invite string privately.

```js
const room = await cero.open(me.room, { name: 'general' })
const invite = await cero.invite(room)
```

**On the other person's device**, use their own `me` and the invite they received.

```js
const room = await cero.open(me.room, { invite })
await cero.put(room.messages, { text: 'Hello' })
```

Find an existing ID with [`cero.get(me.room)`](#list-your-handles). An unknown ID
returns `UNKNOWN`. An ID from another handle type, blank ID or invite, extra selector or
misspelled option returns `INVALID`.

## Invite someone

An invite is a string that lets its holder join one handle.

```js
const invite = await cero.invite(room, { role: 'reader', ttl: '1d' })
```

| option    | default    | meaning                                                             |
| --------- | ---------- | ------------------------------------------------------------------- |
| `role`    | `'member'` | The role the joiner gets, at most your own.                         |
| `ttl`     | never      | How long it is valid: ms, or `'12h'`, `'2d'`.                       |
| `reuse`   | single use | `true` admits more than one joiner, at most as `member`.            |
| `confirm` | `false`    | `true` makes each join wait for a member to accept it.              |
| `data`    | `null`     | Bytes the joiner reads before joining. Unsigned: a hint, not proof. |
| `to`      | anyone     | The id of the one member it lets in. Single use, never `confirm`.   |
| `from`    | none       | A handle you share with `to`: the invite reaches them there.        |

Options that are not a plain object, a role that is not a rank, a `ttl` that is not a duration, or
`reuse` above `member` throw `INVALID`; a role above your own throws `DENIED`. On `me`, `cero.invite(me)`
mints a device invite: see [Link a device](identity.md#link-a-device).

```js
import b4a from 'b4a'
import { Invite } from '@cero-base/core/invite' // add @cero-base/core to your dependencies

const code = await cero.invite(room, { data: b4a.from('from ana') })
Invite.parse(code).data // on the joiner's side, before joining
```

Any device whose member can invite (member, admin, owner, never a reader) answers joins while online,
not only the one that minted the invite. Cero reopens handles with live invites at boot, so the app
need not have the handle open.

## Revoke an invite

```js
await cero.revoke(room, code) // true the first time, false afterwards
await cero.revoke(room, row.id) // or the id of its row in room.invites
```

Revoking needs the remove permission (admin or owner), `DENIED` otherwise, and turns away the joins
still waiting on a `confirm` invite. An invite outlives its minter: it works until revoked, expired
or spent.

## Invite someone you know

Someone you already share a handle with needs no invite sent to them: name them with `to`, and
the handle you share with `from`.

```js
// plans and general are handles you are in; ben is his row in general.members
await cero.invite(plans, { to: ben.id, from: general, ttl: '7d' })
```

Ben's device opens `general` and picks up a sealed invitation. Cero joins `plans` for him.
The first call returns the invite string. A retry through the same room for the same role
returns `null` once the pass is there, while Ben is joining or once he is a member.
It preserves the original invite, role and expiry. A retry never extends the deadline.

| option | default    | meaning                                                 |
| ------ | ---------- | ------------------------------------------------------- |
| `to`   | required   | Their member id.                                        |
| `from` | required   | The handle you share with them, where you can write.    |
| `role` | `'member'` | The role they get, at most your own.                    |
| `ttl`  | never      | How long the invite stays open: ms, or `'12h'`, `'2d'`. |

You need invite permission in `plans` and write permission in `general`. Missing permissions
or a role above your own give `DENIED`. A recipient without a device in `general` gives `UNKNOWN`.
A different role, `confirm`, `reuse`, `data` or a device invite with `from` gives `INVALID`.
An older room without the necessary operations gives `UNSUPPORTED`.

Cero saves the sealed pass locally for delivery. If the sender closes during that step, reopening
resumes the saved delivery. An existing invite without a matching pass in `general` gives
`INVALID` until delivery can be verified. To replace that invite, revoke it and invite again.

```js
const { data: waiting } = await cero.get(plans.invites, { to: ben.id })
const { data: member } = await cero.get(plans.members, ben.id)
if (member?.status !== cero.STATUS.IN && waiting.length) await cero.revoke(plans, waiting[0].id)
```

The invite is a row of `plans.invites` whose `to` is Ben's member id, and `cero.revoke` takes it
back, with the remove permission. It lets in only Ben: a join by anyone else with it rejects
`DENIED` with `err.reason` `'denied'`.

- `plans` appears on his list without his app deciding. `cero.leave` removes it.
- A removal in `plans` by an admin or the owner ends these invites, as it spends the ones that let
  people in without `confirm`. Invite again.
- Without a mirror, his device and one device of `plans` must be online together once.
- Give it a `ttl`: until Ben comes, it stays open to the devices he had when it was made, one he
  removed since included.
- With `to` alone the invite lets in only Ben, and you send it to him like any other.

## Join a handle

Use the invite on the other person's device. `open` returns the existing room if you've already joined.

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

**After 30 seconds**, `open` returns `TIMEOUT` but the join continues across restarts.
Watch your room list to see when the keys arrive. Later denials and expiry reach `onerror`.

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
| `IN`                 | Ready to [reopen by ID](#open-a-handle). |
| `DENIED` / `EXPIRED` | Check `reason` or ask for a new invite.  |

Call `rooms.destroy()` to stop watching. To stop **joining**, call `await cero.cancel(me, invite)`.
Any device can cancel an `ASKING` or `JOINING` attempt with any invite for that room.
Cero cancels incomplete joins on startup after two days.

<details>
<summary>Retries and refusals</summary>

- The same invite waits on the existing join. A new invite replaces it across devices. The old `open` rejects with `CANCELLED` once the requesting device reconnects.
- After `NETWORK_ERROR`, retry `open`. Replace an invalid (`INVALID_INVITE`) or expired (`EXPIRED`) code.
- For `DENIED`, read `err.reason`. A member can supply a reason. Automatic reasons are `revoked`, `spent` (already used), `removed` (invalidated by a removal) and `denied` (intended for someone else).

</details>

## Confirm joins

Set `confirm: true` to review each join. Otherwise the invite grants access automatically.
Every member can see requests. Only members with invite permission can answer.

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

`approve` is your prompt. Show the requested `role` and identify the person with
`hid.encode(request.identity)` from `hypercore-id-encoding`. The `ASKING` filter excludes
`ADMITTED` requests awaiting delivery or a claim.

The first answer wins across devices. Requests survive restarts.

| To handle              | Do this                                                |
| ---------------------- | ------------------------------------------------------ |
| A lower role           | `await cero.accept(room, request, { role: 'reader' })` |
| `UNKNOWN` or `EXPIRED` | Refresh the list. The request may already be settled.  |
| `NOT_WRITABLE`         | Ask a member with write access.                        |
| `INVALID` or `REFUSED` | Check the invite's role and your own permissions.      |

## Set roles

```js
// memberId: a member's id, which is me.id on their device
await cero.set(room.members, { id: memberId, role: 'admin' })
```

| role     | write | invite | assign | remove |
| -------- | ----- | ------ | ------ | ------ |
| `owner`  | yes   | yes    | yes    | yes    |
| `admin`  | yes   | yes    | yes    | yes    |
| `member` | yes   | yes    | no     | no     |
| `reader` | no    | no     | no     | no     |

Admins and owners can change a lower-ranked member's role up to their own rank.
Otherwise the change fails with `REFUSED`. Use `can(role, 'invite')` from
`@cero-base/core/utils` to check permissions in your UI.

All members can edit their own `name` and `avatar`. On older handles that restrict
reader profile edits, a direct edit fails with `REFUSED` and `sync('profile')` skips it.

## Check membership

```js
const { data: member } = await cero.get(room.members, memberId)
if (member?.status === cero.STATUS.IN) console.log(member.role)
if (member?.status === cero.STATUS.REMOVED) console.log(member.removedBy)
```

`cero.watch(room.members, memberId)` follows the same person through removal, departure
and rejoining. A current member has their usual fields plus `status: cero.STATUS.IN`.
For a known departure, the result contains only `id`, `status` and `removedBy`.
`STATUS.LEFT` means they left on their own and `removedBy` is `null`.
`STATUS.REMOVED` identifies a removal and `removedBy` gives the actor's id.

A `null` result means the device has no record yet. Membership may still be syncing.
Wait for a recorded departure before removing someone from a related room.
Listing `room.members` returns current members only, with their stored fields.

## Remove a member

```js
await cero.del(room.members, memberId) // the member and every device of theirs
await cero.del(room.devices, deviceId) // one device, the member stays: an id from room.devices
```

Admins and owners can remove lower-ranked members. Removing a peer of equal or higher rank
fails with `REFUSED`. The removed member sees `role: null` in `room.status`.

- **Returning after removal** requires a new invite. Older codes fail with `DENIED` and reason `removed`.
- **Other invitees** also need fresh codes after a member or device removal. Cero invalidates automatic invites and unfinished automatic joins. Confirmed invites and explicitly accepted joins survive.

## Remove and rotate the key

Removing a member or device as an admin or owner [rotates the key](how-it-works.md)
before `cero.del` resolves. That blocks access to future writes.

```js
const { epoch } = await cero.rotate(room) // rotate without removing anyone
```

Manual rotation requires removal permission (`REFUSED`) and must run outside a transaction (`INVALID`).

## Leave a handle

Choose one action.

| Goal                                        | Call                          |
| ------------------------------------------- | ----------------------------- |
| Close on this device and keep membership    | `await cero.close(room)`      |
| Leave on all your devices and drop the keys | `await cero.leave(room)`      |
| Dismiss an ended entry from your list       | `await cero.del(me.room, id)` |

If other members remain, the last owner must promote someone before leaving or `leave` fails with `INVALID`.

```js
await cero.set(room.members, { id: memberId, role: 'owner' })
await cero.leave(room)
```

**Leaving** sets `cero.STATUS.LEAVING` until another device or mirror stores the change.
The row then disappears. If you're alone and nobody is waiting to join, it disappears immediately.
Cero resumes unfinished leaves on startup and stops retrying after two days.

**Rejoining** with a fresh invite works as usual. After a voluntary departure, an older or reusable
code needs [approval](#confirm-joins). After removal, only a fresh code works.

<details>
<summary>When rows and watches disappear</summary>

- `REMOVED` records the actor in `removedBy`. If a late join used an invalidated invite, the row has a `reason` instead.
- `REMOVED`, `DENIED` and `EXPIRED` clear on startup after two days. `CANCELLED` can clear sooner once the requesting device sees the cancellation in the room.
- Deleting an `IN`, `LEAVING`, `ASKING` or `JOINING` row fails with `REFUSED`.
- Pair each `open` with a `close`. The last close stops app watches. An RPC page reload releases that page's opens.
- Cero keeps the most recently used idle handles open (`handles.idle` defaults to 16). Extension watches run until the handle actually closes. Leaving, removal or `cero.close(me)` closes it immediately.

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

A list defaults to `cero.STATUS.IN`. Select a different `status` or several statuses to follow
joins, departures or removals. A lookup by id returns the row at any stage.
`encryptionKey` is the handle's secret: never log it or send it anywhere. `cero.watch(me.room)`
follows the list, a joined handle once you are in. [Network](network.md) covers `cero.activate`.

## Next

- [Your devices](identity.md) to be the same member on every device.
- [Network](network.md) to sync through mirrors, over Bluetooth, and across many handles.
- [How it works](how-it-works.md) for what happens on join, removal and rotation.
