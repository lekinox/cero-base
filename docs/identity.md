# Your devices

[Docs](README.md) · Previous: [Sharing](handles.md) · Next: [Network](network.md)

Every device you link shares the same `me.id`, data and room memberships. Each device
has its own `me.device.id` and signing key.

| What you want                                   | What to use                                               |
| ----------------------------------------------- | --------------------------------------------------------- |
| Create an identity on an empty device           | [First run](#first-run)                                   |
| Add a device and approve it from another device | [Link a device](#link-a-device)                           |
| Restore access using a recovery phrase          | [Recover from the phrase](#recover-from-the-phrase)       |
| Replace the current identity on this device     | [Switch to another identity](#switch-to-another-identity) |
| Revoke access for a lost device                 | [Remove a device](#remove-a-device)                       |

**Keep a device of your identity reachable when linking or recovering.** A recovery phrase
proves your identity. Your devices hold the data.

## First run

```js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const held = await cero.peek('./data', spec)
const me = await cero('./data', spec, { name: 'laptop' })
if (held === null) showOnce(await cero.reveal(me))
```

This example creates an identity on an empty store. `showOnce` represents a private
screen where the user can save their phrase. Keep the phrase out of logs and command
arguments. The default is 12 words. Use `{ identity: { words: 24 } }` for 24 words.

If the app offers a choice, call `peek` first. A result of `null` means you can create,
link or recover. For `cero.SETUP.READY`, reopen the directory. For `cero.SETUP.LINKING`
or `cero.SETUP.RECOVERING`, reopen it to resume setup without resending credentials.

## Link a device

**1. On the existing device**, show a device invite. `showInvite` and `confirm` below
represent your UI. Keep this screen open to approve the new device.

```js
const invite = await cero.invite(me)
showInvite(invite)

for await (const { data } of cero.watch(me.requests, { status: cero.STATUS.ASKING })) {
  for (const request of data) {
    if (await confirm(request.id)) await cero.accept(me, request)
    else await cero.decline(me, request, { reason: 'not mine' })
  }
}
```

A device invite is single-use and lasts two hours by default. A [room invite](handles.md#invite-someone)
grants access to just one room. Only use a device invite for your own device.

**2. On the new device**, scan or paste the invite and open a fresh directory. Use the same
channel and mirror settings as the original device, if configured.

```js
const phone = await cero('./phone-data', spec, {
  invite,
  name: 'phone',
  onpairing: (id) => showRequestId(id)
})
```

**3. Compare the request IDs on both screens.** Accept only the matching request.
The new device finishes opening after approval. It can link other devices, but it has no
copy of the recovery phrase. Calling `cero.reveal(phone)` on it throws `INVALID`.

In process, `pairing.timeout` defaults to 30 seconds. Set it to `0` to wait for approval
until the invite expires. The UI client waits for approval until expiry. After a timeout,
reopen the same directory without the invite to resume. A denial returns `DENIED`
and clears the pending request.

## Recover from the phrase

Use a fresh directory and the same network settings as your other devices. Enter the
phrase in a private UI. A valid phrase authorizes a new device key without manual approval.

```js
const me = await cero('./recovered', spec, { phrase })
```

- **`INVALID`** can mean a mistyped phrase. Check `err.rule` before asking for it again.
- **`TIMEOUT`** means the device could not finish connecting. Recovery has three steps.
  Each can wait up to `pairing.timeout` (30 seconds by default). Use `0` to wait indefinitely.
- **Retry** with `await cero('./recovered', spec)`. The new device saves the seed before
  waiting. `cero.peek` returns `cero.SETUP.RECOVERING` until recovery finishes.

For nearby recovery, enable Bluetooth on both devices and pass `bluetooth: { on: true }`
on the new device. See [How it works](how-it-works.md#your-devices-and-recovery)
and [local key storage](#encrypt-the-seed-at-rest).

## Open your handles on it

```js
// me from the device you just added
const { data: rooms } = await cero.get(me.room)
for (const { id } of rooms) await cero.open(me.room, { id })
```

Handles do not open by themselves on a new device. The list arrives with the rest of your data, and
you open each handle by id. The first open by id waits for a device already in that handle, and rejects
`TIMEOUT` after 30 s.

## Erase this device

Use `await cero.erase(me.device)` to remove this device from the identity and delete its
local data. Cero refuses to erase the last device. A copied descriptor or a device
saved before a switch cannot authorize the operation. Use `cero.close(me)` to shut
down and keep the store.

## Switch to another identity

Use `cero.switch` when the app is already open and the user wants this device to
belong to another identity. **Confirm first. A successful change deletes the old
local store.** Keep the returned `me` for subsequent calls.

```js
// Recover with the other identity's phrase.
const restored = await cero.switch(me, { phrase })
```

Cero opens the new identity alongside the current one using the same channel, mirrors
and other options. A bad phrase or a timeout leaves the current store intact. Passing
the current identity's phrase returns the same `me`.

```js
// Alternatively, link to an identity using an invite from one of its devices.
const linked = await cero.switch(me, { invite, onpairing: (id) => show(id) })
```

Compare the displayed ID with the request on the inviting device before accepting it.
The request can wait for approval until the invite expires. After approval, Cero waits
up to `pairing.timeout` (30 seconds by default) to join the identity. An invalid invite,
denial or timeout leaves the previous identity in place.

While a switch is waiting, a second switch or closing `me` cancels the first attempt
with `CLOSED`. Once Cero starts replacing the store, closing waits for that step to finish.
If the process stops midway, the next launch finishes or rolls back the change.
The direct app and UI use the same API. On a new directory pass credentials to the
launcher instead, as shown in [First run](#first-run).

## Remove a device

```js
const { data: devices } = await cero.get(me.devices) // [{ id, memberId, name, isMobile, ... }]
await cero.del(me.devices, lostId) // lostId: the id of the device you lost
```

`me.device.id` is this device's own id. A removed device loses its seat in your root and in every
handle, the root rotates its key so the device reads nothing written after, and the device's key
never comes back: not by a
claim, a join or a link, nor through a device it links. It returns only as a new device, after a
wipe, with the phrase or an invite you accept. A device that holds the phrase can still come back
that way: anyone with the phrase is you. A handle where you only read hears of the removal from a
device of yours, and a member there who may remove rotates its key. A handle at a
version from before Cero told handles of removals hears of it once an owner or an admin moves it up, the next
time a device of yours opens it or your devices change.

## Encrypt the seed at rest

```js
const storageKey = await keychain.get('cero') // 32 bytes; keychain is your OS keychain binding
const fresh = !(await cero.peek('./data', spec, { storageKey }))
const me = await cero('./data', spec, { storageKey })
```

The seed and this device's key sit in the data directory unencrypted unless you pass `storageKey`.
The keys of the root and of every room stay readable there either way, so keep the directory private
to the app.
Cero never stores the key: source it from the OS keychain and pass the same one on every open, and to
`cero.peek`.

## Next

- [Network](network.md) for the channel and mirrors every device of yours shares.
- [Apps](apps.md) to run Cero in a worker and keep the phrase out of the UI.
- [How it works](how-it-works.md) for what recovery does step by step.
