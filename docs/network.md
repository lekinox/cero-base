# Network

[Docs](README.md) · Previous: [Your devices](identity.md) · Next: [Apps](apps.md)

Cero discovers peers and syncs directly by default. Start with `await cero('./data', spec)`.
Add a service only when you need it.

| What you need                                               | How to enable it                                                   |
| ----------------------------------------------------------- | ------------------------------------------------------------------ |
| A device can catch up while other members are offline       | [Store encrypted data on a mirror](#sync-offline-through-a-mirror) |
| Two online devices cannot connect directly                  | [Use a relay](#connect-through-a-relay)                            |
| The app is running with a room closed                       | [Sync closed rooms with Pulse](#bring-closed-handles-up-to-date)   |
| The app is closed and a phone should receive a notification | [Set up push notifications](#push-notifications)                   |
| Nearby devices have no internet connection                  | [Enable Bluetooth](#sync-nearby-over-bluetooth)                    |

For apps with a worker, set `channel`, `mirrors` and `relays` in [`serve`](apps.md#run-the-worker).
The examples below use the [quickstart](quickstart.md) imports and run in one process.

## Keep apps apart with a channel

```js
const me = await cero('./data', spec, { channel: 'my-app-staging' })
```

Use the same `channel` on all devices that should discover each other. Give staging and
production different channels and separate directories. A directory remembers its first
channel. Changing or omitting it on a later open throws `CHANNEL_MISMATCH`.

## Connect through a relay

A [relay](../services/relay/README.md) forwards encrypted traffic when a direct connection
fails. Both peers must be online. Copy the relay's public key from its startup log.

```js
const me = await cero('./data', spec, { relays: [relayKey] })
```

## Sync offline through a mirror

A [mirror](../services/mirror/README.md) keeps encrypted blocks for rooms and files.
Alice can send a message, sync with the mirror and go offline. Bob can then download it
from the mirror. Give both devices the same list of mirror public keys.

```js
const me = await cero('./data', spec, { mirrors: [mirrorKey] })
```

Without mirrors, a member who has synced the full history can serve it to others.
With mirrors, a device can keep a partial copy. A room uses the two closest configured
mirrors for data and push notifications. Mail uses every configured mirror.

To run a mirror in your own Node.js process, install `blind-peer` and `b4a` and run this
separately from the app.

```js
import BlindPeer from 'blind-peer'
import b4a from 'b4a'

const mirror = new BlindPeer('./mirror-store')
await mirror.listen()
console.log(b4a.toHex(mirror.publicKey)) // your mirrorKey
```

Keep `./mirror-store` across restarts so the mirror retains its public key. If you supply a
custom swarm, give it a persistent key pair too.

**Joining while members are offline.** The mirror holds a join request until a member
comes online. It can also hold the reply until the joiner returns. Invites contain no mirror
addresses, so both devices need matching mirror settings. The mirror keeps the 32 most
recent pending joins. Other joiners can still connect when a member and the joiner are online together.

## Background the app

```js
await cero.suspend(me) // to the background: network, storage and Bluetooth pause
await cero.resume(me) // back in front
```

They are the app's lifecycle, so they take `me`: on a handle they throw `INVALID`. Between the two,
`status.suspended` is `true` on `me` and on every handle. `suspend` gives a write no peer has taken
yet up to 2 s to reach a connected one before it pauses, and a `resume` ends that wait at once. Both
are safe to repeat.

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

Use push to notify a phone even when the app is closed. A write reaches the mirror, the
mirror forwards an encrypted notification to the gateway, and Firebase delivers it to
subscribed devices. Firebase sees the topic and its subscribers. The message stays encrypted.

### 1. Connect the mirror and gateway

1. Deploy a [mirror](../services/mirror/README.md) and pass its public key to the app in `mirrors`.
2. Choose a [standalone push gateway](../services/push/README.md) or the [mirror's optional push profile](../services/mirror/README.md#run-both-together).
   Only the gateway needs Firebase credentials.
3. Copy the **gateway's public key** from its startup log to `PUSH_GATEWAY_KEY` on the
   mirror and restart the mirror.

### 2. Choose which writes notify

Set `push: true` on the relevant [collection](schema.md#push-a-notification-on-a-write)
and rebuild the spec.

```js
const schema = {
  room: {
    profile: t.single({ name: t.string }),
    messages: t.collection({ text: t.string }, { push: true })
  }
}
```

A regular write now triggers push delivery. Cero can combine several writes into one notification.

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

Cero subscribes this device to its rooms, unsubscribes when it leaves a room and
prioritizes sync for a room when a push arrives.

### 4. Handle a notification while the app is closed

The [Expo Bare Kit](https://github.com/holepunchto/expo-bare-kit) notification worker
runs separately from the UI. Import the full spec in the worker. Cero verifies the payload
before calling your function.

```js
// worklets/push.js
import { push } from '@cero-base/cero/push'
import { spec } from '../spec/index.js'

export default push(spec, ({ name, ref, row }) => {
  if (ref !== 'messages') return
  return { title: name ?? 'Chat', body: row?.text ?? 'New message' }
})
```

The app's notification extension passes the worker the base64 `payload`, the app's
`storage` directory and, if configured, the base64 `storageKey`. On iOS the app and extension
need access to the same app group directory.

The handler receives `{ id, type, name, newer, ref, row }`. The row can be `null` when
the message is too large to include. Use a fallback, or always show generic text to keep
message contents off the lock screen.

| It returns        | The worker answers | The device              |
| ----------------- | ------------------ | ----------------------- |
| `{ title, body }` | `{ title, body }`  | shows that notification |
| nothing           | `{}`               | shows nothing           |
| throws            | `{}`               | shows nothing           |

The app's notification extension decides whether to drop a result with no title.
The plugin's default extension can still show the original notification.

Cero checks the sender against the last writer list this device synced. A forged notification,
a sender without write access or a room this device has never opened will not reach the handler.
Calling `push` without a handler throws `INVALID`.

### Custom messaging

A messaging adapter supplies `subscribe(topic)`, `unsubscribe(topic)` and `on('push', fn)`.
Call `fn` with the payload bytes. Use [`verify`](api.md#cero-baseceropush) while the app is
running and `receive` to read a closed app's store.

```js
const { data: topics } = await cero.get(me.topics)
const { data: status } = await cero.get(room.status)
console.log(status.topic) // the topic for this room
```

## Many handles

```js
// room: any room you have open
await cero.activate(room) // the room on screen: ranked first
await cero.activate(room, false) // ranked last: on the swarm only while a slot is spare
```

Handles are ranked by their last update, from anyone, and opening one counts: the latest 8 search
and announce, the rest wait their turn. A handle in use does not wait: it searches and announces
the moment something lands in it or is written to it, and for 30 s after its last use, so handles
at the edge do not churn the DHT. Your own data, on `me`, always searches.

A handle off the swarm still reads, writes and watches. It still syncs over the connections other
handles bring in and through your mirrors. `cero.activate` has nothing to do with `cero.suspend`: a
suspended app keeps its ranks.

A handle keeps the network keys of the last 8 devices it synced with over the swarm, on this device
only, and dials them by those keys when it goes on the swarm, when it is used and when the app
resumes. A member who opens a handle and writes reaches your device at once, whether the handle is
on the swarm on your side or not. A mirror is not kept, nor a device met over Bluetooth alone, and
a device that leaves or is removed keeps none.

```js
const me = await cero('./data', spec, {
  presence: { active: 8, idle: 30000, known: 8, connections: 40 }
})
```

Those are the defaults: `active` handles search and announce at once besides the ones in use,
`idle` is the ms a handle stays on after its last use, or keeps its slot, and `known` is how many
devices a handle keeps, 0 for none.

`connections` is how many connections the device keeps at once. A device that dials in past it is
told to try later, and the ones connected keep their place. Raise it on a device many others reach
directly at the same moment, such as one that shares each of its handles with a different device;
with a mirror, those devices sync through the mirror's one connection.

## Bring closed handles up to date

Normally a closed room catches up when you reopen it. With [Pulse](../services/pulse/README.md),
a running app can sync a closed room as soon as another device writes to it. Pulse carries a
timestamp. The actual data comes from a peer or mirror.

Copy the service's public key into `extensions.js` and rebuild the spec.

```js
// extensions.js
import { bundled, pulse } from '@cero-base/cero/extensions'

export const extensions = [...bundled, pulse('PASTE_PUBLIC_KEY_HERE')]
```

```js
// build.js
await build('./spec', schema, { extensions: '../extensions.js' })
```

`pulse` declares a local collection, so the spec is built with it: `cero()` with a spec built
without it throws `INVALID`. The build needs no key, so a list in memory works too, naming the same
extensions at build and at open:

```js
await build('./spec', schema, { extensions: [...bundled, pulse()] })

const me = await cero('./data', spec, {
  extensions: [...bundled, pulse(pulseKey)]
})
```

On every device that runs it:

- Cero announces local writes at most once every 100 ms per handle. It retries pending
  announcements after a disconnect or restart.
- A newer notice starts a sync, even if the room is closing or idle in the cache. Cero
  holds the room until a remote write arrives or 10 seconds pass. It can sync four rooms at once.
- On reconnect, the service sends the latest timestamps. Cero wakes up to 32 rooms with
  missed notices. The others catch up on the next write or open.
- Pulse pauses with `cero.suspend(me)` and resumes with `cero.resume(me)`. App operations
  continue if the service is down.

Notices can arrive late or more than once. A room that times out can catch up on its
next write or open.

`me.local.pulses` keeps a row per handle id, on this device only. Its `heard` is the time a write
from another device last landed in that handle on this device, 0 before the first; the other
fields are the extension's own. A UI shows what changed in a handle it keeps closed by reading
`heard` against its own mark of what was read:

```js
for await (const { changes } of cero.watch(me.local.pulses, { changes: true })) {
  for (const { next } of changes) if (next) badge(next.id, next.heard > lastRead(next.id))
}
```

The service keeps one time per handle, under a key every member derives from the handle's newest
key: it sees no data, handle id, topic or member, and a device that is not in a handle cannot tell
it of a write there. After a rotation the handle has a new key on the service, so a member removed
before it cannot wake its devices. It sees which keys one connection follows, so it can tell that
two handles are followed from the same device. It refuses a time more than a minute ahead of its
own. Check the device clock if notices are missing.

## Sync nearby over Bluetooth

```js
const me = await cero('./data', spec, { channel: 'my-app' })

await cero.discover(me, true)
const { data: status } = await cero.get(me.status)
status.nearby // see the table
const { data: peers } = await cero.get(me.nearby) // [{ id, device, name, isMobile }]
```

Bluetooth is a transport, not another API: the same refs, roles and data ride over it with no
internet, between your own devices too, and a phrase recovers over it. `me.nearby` lists the devices
linked, one row each: `id` is the person (`me.id` on your other devices), `device` tells two devices
of one person apart, strangers on the same channel included; a stranger syncs nothing it has no key for. macOS 13+, iOS and Android are supported.

`name` comes from the peer's `me.profile`, else their member row in a handle you share and have open, else
`null`; `isMobile` is their device's option. Only Bluetooth carries them, with proof of whose device
it is. `cero.watch` follows both refs, renames included.

| `status.nearby`            | means                         | do                                  |
| -------------------------- | ----------------------------- | ----------------------------------- |
| `cero.STATUS.ON`           | the radio runs                |                                     |
| `cero.STATUS.STARTING`     | the radio is coming up        |                                     |
| `cero.STATUS.WAITING`      | the OS Bluetooth is off       | ask the user to turn it on          |
| `cero.STATUS.UNAUTHORIZED` | no Bluetooth permission       | send the user to the app's settings |
| `cero.STATUS.OFF`          | stopped                       | `cero.discover(me, true)`           |
| `cero.STATUS.UNSUPPORTED`  | no Bluetooth on this platform |                                     |

Every `cero()` has Bluetooth, with the radio off. The app turns it on and off from its own setting,
`cero.discover(me, true)` and `cero.discover(me, false)`, at every start: Cero stores neither the radio
nor the topic.

The radio links with the devices in range on the same channel and topic. The default topic is the
channel's own; `cero.discover(me, true, { topic: 'hall-1' })` moves to another, such as one hall of an
event, and a call without a topic goes back to the default. A new topic drops the links on the old
one. The channel still bounds it: the same topic on another channel is another topic, so a preview
build never meets production.

```js
const me = await cero('./data', spec, { channel: 'my-app', bluetooth: { on: true, topic: 'expo' } })
```

`bluetooth` sets the start: `on`, and `topic`, which becomes the default one. A phrase recovers
over Bluetooth only with the radio on at start, since the recovery runs inside `cero()`.
`pipe: 'gatt'` picks the other data pipe, `'l2cap'` by default, and both peers must match;
`maxOutbound` and `maxInbound` cap the links.

An invite works over Bluetooth too, with no internet: the joiner runs the same
`cero.open(me.room, { invite })` as online, and the join travels over the link to a member's device in
range.

## Mixed app versions

```js
// showUpdatePrompt is your UI
for await (const { data } of cero.watch(room.status)) if (data.behind) showUpdatePrompt()
```

Devices on different releases of the app keep working together. Each handle, and the root, is at a
version of the app, `status.version`, and every device writes as that version: a device on a newer
release leaves out what the handle has not turned on, and an owner's or an admin's device moves the handle to the
version its release asks for ([Schema](schema.md#a-handles-version)). A device on a release below
that version is behind: it reads and syncs, `status.behind` holds the version, and `put`, `set`,
`del`, `call`, `tx`, `invite`, `accept`, `decline`, `revoke` and `rotate` throw `BEHIND` until the
update, since a write from a view missing the newer rows would overwrite them for everyone. Only
`leave` goes through, unless the root is behind. Once the app upgrades, the next open applies what
it skipped. A device behind in its root is behind in every handle, so watch `me.status` as well as
`room.status` for each open handle.

## Next

- [Apps](apps.md) to run Cero in a worker behind an Electron or Expo UI.
- [Your devices](identity.md) for recovery, which needs the same channel and mirrors.
- [How it works](how-it-works.md) for what a mirror holds and why it reads nothing.
