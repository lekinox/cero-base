# Network

[Docs](README.md) · Previous: [Your devices](identity.md) · Next: [Apps](apps.md)

By default, your app's devices find each other over the internet and sync directly. Start with
`await cero('./data', spec)` and add a service only when you need it.

| What you need                                               | How to enable it                                                 |
| ----------------------------------------------------------- | ---------------------------------------------------------------- |
| Peers come online at different times                        | [Store encrypted data on a mirror](#sync-through-a-mirror)       |
| Two online devices cannot connect directly                  | [Use a relay](#connect-through-a-relay)                          |
| The app is running with a room closed                       | [Sync closed rooms with Pulse](#bring-closed-handles-up-to-date) |
| The app is closed and a phone should receive a notification | [Set up push notifications](#push-notifications)                 |
| Nearby devices have no internet connection                  | [Enable Bluetooth](#sync-nearby-over-bluetooth)                  |

For apps with a worker, set `channel`, `mirrors` and `relays` in [`serve`](apps.md#run-the-worker).
The examples below use the [quickstart](quickstart.md) imports and run in one process.

## Keep apps apart with a channel

Give staging and production different channels so their devices never meet.

```js
const me = await cero('./data', spec, { channel: 'my-app-staging' })
```

Use the same `channel` on every device that should find the others, and a separate directory per
channel. A directory remembers its first channel. Changing or omitting it later throws
`CHANNEL_MISMATCH`.

## Connect through a relay

A [relay](../services/relay/README.md) passes encrypted traffic between two online devices that
cannot connect directly. Copy the relay's public key from its startup log.

```js
const me = await cero('./data', spec, { relays: [relayKey] })
```

## Sync through a mirror

A [mirror](../services/mirror/README.md) keeps an encrypted copy of your rooms and files, so people
need not be online together. Alice sends a message, syncs with the mirror and goes offline. Bob
later gets it from the mirror. Give every device the same list of mirror public keys.

```js
const me = await cero('./data', spec, { mirrors: [mirrorKey] })
```

Without mirrors, a member who has the full history serves it to others. With mirrors, a device can
keep a partial copy. A room uses the two closest mirrors in your list for data and push
notifications. Mail (`cero.send`) uses every mirror.

To run a mirror yourself in Node.js, separate from the app, install `blind-peer` and `b4a`:

```js
import BlindPeer from 'blind-peer'
import b4a from 'b4a'

const mirror = new BlindPeer('./mirror-store')
await mirror.listen()
console.log(b4a.toHex(mirror.publicKey)) // your mirrorKey
```

Keep `./mirror-store` across restarts so the mirror keeps its public key. If you supply a custom
swarm, give it a persistent key pair too.

**Joining while members are offline.** The mirror holds a join request until a member comes
online, and holds the answer until the joiner returns. Invites carry no mirror addresses, so both
devices need the same mirror settings. The mirror keeps the 32 most recent pending joins. Older
ones still go through when a member and the joiner are online together.

## Background the app

Pause Cero while your app is in the background.

```js
await cero.suspend(me) // to the background: network, storage and Bluetooth pause
await cero.resume(me) // back in front
```

Call both on `me`. On a handle they throw `INVALID`. While suspended, `status.suspended` is `true`
on `me` and every handle. Before pausing, `suspend` gives unsent writes up to 2 seconds to reach a
connected device, and `resume` ends that wait early. Both are safe to repeat.

```js
// React Native; me from cero(ipc)
import { AppState } from 'react-native'

AppState.addEventListener('change', (state) => {
  if (state === 'background') cero.suspend(me)
  if (state === 'active') cero.resume(me)
})
```

```js
// Electron main; win is your BrowserWindow
import { powerMonitor } from 'electron'

powerMonitor.on('suspend', () => win.webContents.send('lifecycle', 'suspend'))
powerMonitor.on('resume', () => win.webContents.send('lifecycle', 'resume'))

// renderer; bridge is what your preload exposes, me from cero(ipc)
window.bridge.onLifecycle((event) => (event === 'suspend' ? cero.suspend(me) : cero.resume(me)))
```

## Push notifications

Push notifies a phone even when your app is closed. A write reaches the mirror, the mirror sends an
encrypted notification to your push gateway, and Firebase delivers it to subscribed devices.
Firebase sees the topic and its subscribers. The message stays encrypted.

### 1. Connect the mirror and gateway

1. Deploy a [mirror](../services/mirror/README.md) and pass its public key to the app in `mirrors`.
2. Choose a [standalone push gateway](../services/push/README.md) or the [mirror's optional push profile](../services/mirror/README.md#run-both-together).
   Only the gateway needs Firebase credentials.
3. Copy the **gateway's public key** from its startup log to `PUSH_GATEWAY_KEY` on the
   mirror and restart the mirror.

### 2. Choose which writes notify

Set `push: true` on the [collections](schema.md#push-a-notification-on-a-write) that should notify,
and rebuild the spec.

```js
const schema = {
  room: {
    profile: t.single({ name: t.string }),
    messages: t.collection({ text: t.string }, { push: true })
  }
}
```

A normal write now sends a notification. Cero may combine several writes into one.

```js
await cero.put(room.messages, { text: 'dinner at 8?' })
```

### 3. Subscribe in the UI

Pass the platform's messaging service to the generated client.

```js
import { cero } from './spec/client.js'
import messaging from '@react-native-firebase/messaging'
import { firebase } from '@cero-base/cero/push/firebase'

const me = await cero(ipc, { push: firebase(messaging()) })
```

Cero subscribes this device to its rooms, unsubscribes when it leaves one, and syncs a room first
when its push arrives.

### 4. Handle a notification while the app is closed

The [Expo Bare Kit](https://github.com/holepunchto/expo-bare-kit) notification worker runs apart
from the UI. Import the full spec in the worker. Cero verifies the notification before calling your
function.

```js
// worklets/push.js
import { push } from '@cero-base/cero/push'
import { spec } from '../spec/index.js'

export default push(spec, ({ name, ref, row }) => {
  if (ref !== 'messages') return
  return { title: name ?? 'Chat', body: row?.text ?? 'New message' }
})
```

Your app's notification extension passes the worker the base64 `payload`, the app's `storage`
directory and, if you use one, the base64 `storageKey`. On iOS, the app and the extension need the
same app group directory.

Your function receives `{ id, type, name, newer, ref, row }`. `row` is `null` when the message is
too large to include. Use a fallback, or always show generic text to keep messages off the lock
screen.

| It returns        | The worker answers | The device              |
| ----------------- | ------------------ | ----------------------- |
| `{ title, body }` | `{ title, body }`  | shows that notification |
| nothing           | `{}`               | shows nothing           |
| throws            | `{}`               | shows nothing           |

The app's notification extension decides whether to drop a result with no title. The plugin's
default extension can still show the original notification.

Cero checks the sender against the writers this device knew at its last sync. A forged
notification, one from a sender who cannot write, or one for a room this device has never opened
never reaches your function. Calling `push` without a function throws `INVALID`.

### Custom messaging

For another push service, pass an adapter with `subscribe(topic)`, `unsubscribe(topic)` and
`on('push', fn)`. Call `fn` with the payload bytes. Use [`verify`](api.md#cero-baseceropush) while
the app runs and `receive` to read a closed app's data.

```js
const { data: topics } = await cero.get(me.topics)
const { data: status } = await cero.get(room.status)
console.log(status.topic) // the topic for this room
```

## Many handles

A device can be in many [handles](handles.md), such as rooms. Cero ranks them by their last update
from anyone, and opening one counts. The top 8 look for peers and the rest wait their turn. Put the
room on screen first:

```js
// room: any room you have open
await cero.activate(room) // the room on screen: ranked first
await cero.activate(room, false) // ranked last: looks for peers only when a slot is free
```

A handle in use always looks for peers: the moment something is written to it or arrives, and for
30 seconds after its last use. Your own data on `me` always looks.

A waiting handle still reads, writes and watches. It still syncs over connections other handles
bring in, and through your mirrors. `cero.activate` is separate from `cero.suspend`: a suspended app
keeps its ranking.

Each handle remembers, on this device only, the last 8 devices it synced with over the internet. It
reconnects to them when it starts looking, when it is used and when the app resumes. So a member
who opens a handle and writes reaches you at once, even while it waits its turn on your side.
Mirrors and devices met only over Bluetooth are not remembered. A device that leaves a handle, or
is removed from it, forgets its list.

```js
const me = await cero('./data', spec, {
  presence: { active: 8, idle: 30000, known: 8, connections: 40 } // the defaults
})
```

- `active`: how many handles look for peers at once, besides the ones in use.
- `idle`: milliseconds a handle keeps looking, or keeps its slot, after its last use.
- `known`: how many devices each handle remembers. `0` for none.
- `connections`: how many devices this device stays connected to at once. It dials out up to three
  quarters of that and never more than 30, leaving room for devices that reach it. Past it, a new
  device is asked to try later and the connected ones keep their place. Raise it on a device many others reach at once,
  such as one that shares a separate handle with each of many devices. With a mirror, those devices
  sync through the mirror's one connection.

## Bring closed handles up to date

A closed room normally catches up when you reopen it. With [Pulse](../services/pulse/README.md), a
running app syncs a closed room as soon as another device writes to it. Pulse only sends a time.
The data itself comes from another device or a mirror.

Add the `pulse` [extension](extensions.md) with the service's public key, and rebuild the spec.

```js
// extensions.js
import { bundled, pulse } from '@cero-base/cero/extensions'

export const extensions = [...bundled, pulse('PASTE_PUBLIC_KEY_HERE')]
```

```js
// build.js
await build('./spec', schema, { extensions: '../extensions.js' })
```

Pulse adds a collection, so build the spec with it. A spec built without it throws `INVALID` at
open. The build needs no key, so an inline list works too. Name the same extensions at build and
at open:

```js
await build('./spec', schema, { extensions: [...bundled, pulse()] })

const me = await cero('./data', spec, {
  extensions: [...bundled, pulse(pulseKey)]
})
```

On every device that runs Pulse:

- Cero tells Pulse about local writes at most once every 100 ms per handle, and retries after a
  disconnect or restart.
- A newer notice starts a sync, even for a room that is closing or idle. Cero keeps the room open
  until another device's write arrives, or for 10 seconds, and syncs up to four rooms at once.
- On reconnect, Pulse sends the latest times. Cero wakes up to 32 rooms with missed notices. The
  others catch up on their next write or open.
- Pulse pauses with `cero.suspend(me)` and resumes with `cero.resume(me)`. The app keeps working
  if the service is down.

Notices can arrive late or more than once. A room that times out catches up on its next write or
open.

**Show what changed.** `me.local.pulses` has one row per handle, on this device only. `heard` is
when a write from another device last arrived there, `0` before the first. The other fields are
Pulse's own. To badge a closed handle, compare `heard` with your record of when the person last
read it:

```js
for await (const { changes } of cero.watch(me.local.pulses, { changes: true })) {
  for (const { next } of changes) if (next) badge(next.id, next.heard > lastRead(next.id))
}
```

**What Pulse sees.** It stores one time per handle, under a key only the handle's members can work
out. It sees no data, handle id, topic or member, and a device outside a handle cannot report a
write there. After a rotation the handle gets a new key on Pulse, so a member removed before it
cannot wake your devices. Pulse can tell that two handles are followed from the same connection.
It ignores times more than a minute ahead of its clock, so check the device clock if notices go
missing.

## Sync nearby over Bluetooth

Nearby devices can sync over Bluetooth without internet on macOS 13+, iOS and Android. Turn on
discovery on both devices and use the same channel, topic and Bluetooth `pipe`. While the internet
is up, the radio looks for devices less often to save battery, and hunts again once it is down.

### Watch nearby devices

```js
await cero.discover(me, true)

const peers = cero.watch(me.nearby)
peers.on('error', (err) => console.error(err.code))
peers.on('data', ({ data }) => {
  console.table(data.map(({ device, name }) => ({ device, name: name ?? 'Nearby device' })))
})
```

Each update, including the first, replaces the list. An empty list means no device is connected
over Bluetooth. Call `peers.destroy()` when the screen closes. Discovery stays on until
`await cero.discover(me, false)` or the app shuts down.

| Field      | Use                                                           |
| ---------- | ------------------------------------------------------------- |
| `device`   | Key each row by device. One person can have several.          |
| `id`       | Group by identity. Your other devices have `id === me.id`.    |
| `name`     | Profile name, else their name in an open handle, else `null`. |
| `isMobile` | Whether the peer is a mobile device.                          |
| `handles`  | The handles that device shows nearby. Empty for most.         |

The list can include strangers. Seeing a device gives no access to its data.
[Join with an invite](handles.md#join-a-handle) as usual while a member is in range.

### Show a handle to nearby devices

An invite works over Bluetooth like any other: hand the code over and the join runs on the link.
Add `nearby: true` to skip the hand-over. The devices linked over Bluetooth then see the handle and
ask to join, and a member accepts.

```js
// the device that shows it
const invite = await cero.invite(room, { nearby: true, confirm: true, reuse: true })
const asks = cero.watch(room.requests, { status: cero.STATUS.ASKING })
asks.on('data', async ({ data }) => {
  for (const request of data) if (await approve(request)) await cero.accept(room, request)
})

// a device nearby
const { data: peers } = await cero.get(me.nearby)
for (const { name, handles } of peers) {
  for (const shown of handles) console.log(shown.name, 'shown by', name ?? 'a nearby device')
}
const [shown] = peers[0].handles // { id, type, name, invite }
const joined = await cero.open(me[shown.type], { invite: shown.invite })
```

- `nearby` needs `confirm: true`, so nobody it reaches is in before a member accepts. Without it,
  or on a device invite, `cero.invite` throws `INVALID`.
- A device shows one invite per handle, the newest, while the handle is open there and the invite
  lives. `cero.revoke`, its `ttl` or its single use ends the showing. It comes back after a restart.
- Every device linked over Bluetooth sees the handle's name and type, strangers too.
- The name and type are what the showing device says, unverified until you join. Its `id` comes
  from the invite. Show who offers a handle: another device can show one of its own under the same
  name.
- A device tells its peers at most 16 of the handles it shows, and keeps at most 16 from each
  peer. It drops an invite that has expired or names a handle type the app lacks.

### Check the radio

```js
const radio = cero.watch(me.status)
radio.on('error', (err) => console.error(err.code))
radio.on('data', ({ data }) => {
  if (data.nearby === cero.STATUS.UNAUTHORIZED) console.log('Allow Bluetooth in Settings')
  if (data.nearby === cero.STATUS.WAITING) console.log('Turn on Bluetooth')
})
```

Call `radio.destroy()` to stop listening. For a single check, read
`(await cero.get(me.status)).data.nearby`.

| `cero.STATUS`              | Meaning                                                  |
| -------------------------- | -------------------------------------------------------- |
| `OFF`                      | Discovery is off (the default).                          |
| `STARTING` / `ON`          | The radio is starting or running.                        |
| `WAITING` / `UNAUTHORIZED` | Bluetooth is off in the OS, or the app needs permission. |
| `UNSUPPORTED`              | This platform has no Bluetooth support.                  |

### Set a topic or recover over Bluetooth

A topic splits nearby devices into groups, such as one per hall.

```js
const me = await cero('./data', spec, { channel: 'my-app', bluetooth: { on: true, topic: 'expo' } })
await cero.discover(me, true, { topic: 'hall-1' }) // switch groups
await cero.discover(me, true) // return to 'expo'
```

- Changing topics drops existing links. Without a topic, Cero uses the channel.
- Pass `bluetooth.on` at startup for [phrase recovery](identity.md#recover-from-the-phrase) over Bluetooth. Cero does not save the radio setting or topic.
- Both peers must use the same `pipe`, `'l2cap'` (the default) or `'gatt'`. Limit links with `maxInbound` and `maxOutbound`.

## Mixed app versions

Devices can run different releases of your app. Watch `status.behind` on `me` and each open
handle. A `me` that falls behind affects every handle.

```js
const controller = new AbortController()
for (const ref of [me.status, room.status]) {
  const status = cero.watch(ref, {}, { signal: controller.signal })
  status.on('error', (err) => console.error(err.code))
  status.on('data', ({ data }) => {
    if (data.behind) console.log('Update required for version', data.behind)
  })
}
```

Call `controller.abort()` to stop both watches.

- **Newer app, older handle.** Writes follow the handle's `data.version`. An owner or admin can [upgrade the handle](schema.md#a-handles-version).
- **Older app, newer handle.** Reads and sync go on. Writes fail with `BEHIND` to protect newer fields. The person can still leave if `me` is current.
- **After updating**, reopen the handle to apply the changes it skipped.

## Next

- [Apps](apps.md) to run Cero in a worker behind an Electron or Expo UI.
- [Your devices](identity.md) for recovery, which needs the same channel and mirrors.
- [How it works](how-it-works.md) for what a mirror holds and why it reads nothing.
