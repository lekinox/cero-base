# Your devices

[Docs](README.md) · Previous: [Sharing](handles.md) · Next: [Network](network.md)

Every device you link acts as you, with the same `me.id`, data and rooms. Each device also has its
own `me.device.id`.

| What you want                            | Read                                                      |
| ---------------------------------------- | --------------------------------------------------------- |
| Create an identity on a new install      | [First run](#first-run)                                   |
| Add a device and approve it from another | [Link a device](#link-a-device)                           |
| Get back in with the recovery phrase     | [Recover from the phrase](#recover-from-the-phrase)       |
| Move this device to another identity     | [Switch to another identity](#switch-to-another-identity) |
| Lock out a lost device                   | [Remove a device](#remove-a-device)                       |

**Keep the recovery phrase safe.** Anyone who has it can take over the identity. The phrase holds
no data, so keep another of your devices, or a [mirror](network.md#sync-through-a-mirror), online
while you link or recover.

## First run

On an empty directory, `cero()` creates an identity. Show its recovery phrase once.

```js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const held = await cero.peek('./data', spec)
const me = await cero('./data', spec, { name: 'laptop' })
if (held === null) showOnce(await cero.reveal(me))
```

`showOnce` stands for a private screen to save the phrase. Keep the phrase out of logs and
command-line arguments. It has 12 words by default. Pass `{ identity: { words: 24 } }` for 24.

`cero.peek` reads a directory without opening it. If your app offers a choice, call it first.
`null` means you can create, link or recover. For `cero.SETUP.READY`, open the directory. For
`cero.SETUP.LINKING` or `cero.SETUP.RECOVERING`, open it again to finish, without the invite or
phrase.

## Link a device

Approve a new device from one you have.

**1. On the existing device**, show a device invite. Keep this screen open to approve the request.
`showInvite` and `confirm` stand for your UI.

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

A device invite works once and expires after two hours by default. Use it only for your own
devices. To add a person to one room, send a [room invite](handles.md#invite-someone).

**2. On the new device**, scan or paste the invite and open a fresh directory. Use the existing
device's [channel](network.md#keep-apps-apart-with-a-channel) and mirrors, if you set them.

```js
const phone = await cero('./phone-data', spec, {
  invite,
  name: 'phone',
  onpairing: (id) => showRequestId(id)
})
```

**3. Check that both screens show the same request ID.** Accept only the matching request. The new
device then opens. It can link more devices but never gets the recovery phrase:
`cero.reveal(phone)` throws `INVALID`.

In a single-process app, the new device waits 30 seconds for approval (`pairing.timeout`). Use `0`
to wait until the invite expires. A UI connected to a [worker](apps.md) always waits until then.
After a timeout, reopen the directory without the invite to resume. A decline returns `DENIED` and
clears the request.

## Recover from the phrase

With the phrase, a new device gets in without another device's approval.

```js
const me = await cero('./recovered', spec, { phrase })
```

Use a fresh directory, the same network settings as your other devices, and a private screen for
the phrase.

- **`INVALID`** can mean a mistyped phrase. Check `err.rule` before asking again.
- **`TIMEOUT`** means the device could not finish connecting. Recovery has three steps. Each waits
  up to `pairing.timeout` (30 seconds by default). Use `0` to wait indefinitely.
- **Retry** with `await cero('./recovered', spec)`. The device saved the phrase's secret, the
  **seed**, before waiting. `cero.peek` returns `cero.SETUP.RECOVERING` until recovery finishes.

For nearby recovery, turn on [Bluetooth](network.md#sync-nearby-over-bluetooth) on both devices
and pass `bluetooth: { on: true }` on the new one. See
[How it works](how-it-works.md#your-devices-and-recovery) and
[how to encrypt the seed](#encrypt-the-seed-at-rest).

## Open your handles on it

A new device lists your [handles](handles.md), such as rooms, without opening them. Open each by id.

```js
// me from the device you just added
const { data: rooms } = await cero.get(me.room)
for (const { id } of rooms) await cero.open(me.room, { id })
```

The first open of each handle waits for a device already in it, and rejects with `TIMEOUT` after
30 seconds.

## Erase this device

`await cero.erase(me.device)` removes this device from your identity and deletes its local data.
Cero refuses to erase your last device. A copy of `me.device`, or one saved before a
[switch](#switch-to-another-identity), cannot erase. To shut down and keep the data, use
`cero.close(me)`.

## Switch to another identity

Use `cero.switch` when the app is open and the person wants this device to belong to another
identity. **Confirm first. A successful switch deletes this device's old data.** Keep the returned
`me`.

```js
// Recover with the other identity's phrase.
const restored = await cero.switch(me, { phrase })
```

Cero opens the new identity next to the current one, with the same channel, mirrors and other
options. A wrong phrase or a timeout changes nothing. The current identity's phrase returns the
same `me`.

```js
// Alternatively, link to an identity using an invite from one of its devices.
const linked = await cero.switch(me, { invite, onpairing: (id) => show(id) })
```

Before accepting, compare the ID with the request on the inviting device. The request waits for
approval until the invite expires. After approval, Cero waits up to `pairing.timeout` to join. An
invalid invite, a decline or a timeout keeps the current identity.

While a switch waits, a second switch or closing `me` cancels it with `CLOSED`. Once Cero starts
replacing the data, closing waits for that step. If the app stops midway, the next launch finishes
or undoes the switch. A UI calls `cero.switch` the same way. On a fresh install, pass the phrase or
invite to `cero()` instead.

## Remove a device

Remove a lost or stolen device from any of your others. Skip `me.device.id`, the one you hold.

```js
const { data: devices } = await cero.get(me.devices) // [{ id, memberId, name, isMobile, ... }]
await cero.del(me.devices, lostId) // lostId: the id of the device you lost
```

- **The lost device is locked out.** Cero removes it from your identity and rooms, and
  [rotates the key](how-it-works.md#encryption-and-key-rotation) to your data. That device, and any
  device it links later, can never rejoin.
- **Your rooms follow.** Your devices report the removal to each room, even where you only read. A
  member who can remove people rotates the room's key. An older room needs an owner or admin to
  [upgrade it](schema.md#a-handles-version) first.
- **You can get back in.** A wiped device can return as a new one through a link or the phrase. So
  can anyone who knows the phrase.

## Encrypt the seed at rest

Pass a `storageKey` to encrypt the seed and this device's key, which otherwise sit unencrypted in
the data directory.

```js
const storageKey = await keychain.get('cero') // 32 bytes; keychain is your OS keychain binding
const fresh = !(await cero.peek('./data', spec, { storageKey }))
const me = await cero('./data', spec, { storageKey })
```

Cero never stores the key. Keep it in the OS keychain and pass the same key on every open and to
`cero.peek`. The keys that open your data and rooms stay readable either way, so keep the directory
private to the app.

## Next

- [Network](network.md) for the channel and mirrors every device of yours shares.
- [Apps](apps.md) to run Cero in a worker and keep the phrase out of the UI.
- [How it works](how-it-works.md) for what recovery does step by step.
