# Network

[Docs](README.md) · Previous: [Your devices](identity.md) · Next: [Apps](apps.md)

Sync while devices are offline through a mirror, sync nearby over Bluetooth, background the app,
keep many handles cheap and bring the closed ones up to date.

```js
// spec from the quickstart, mirrorKey from your mirror below
const me = await cero('./data', spec, {
  channel: 'my-app',
  mirrors: [mirrorKey]
})
```

Cero finds peers over the DHT and syncs directly with them. Devices that start together meet within
seconds, and meet again as fast after a restart, a dropped connection or a network change. These options change how peers
meet, never what they sync. Give every device of your app the same ones.

## Keep apps apart with a channel

```js
const me = await cero('./data', spec, { channel: 'my-app-staging' })
```

A channel is a label: only peers on the same channel meet. Use one per app, or one per environment,
so a test build never talks to production. A directory keeps the first channel it is opened with;
opening it with a different channel, or none, then throws `CHANNEL_MISMATCH`.

## Sync offline through a mirror

Two devices sync only while both are online. A mirror is an always-on peer that holds your handles'
and files' encrypted blocks, so a device catches up on the writes it missed while offline. It is
blind: it stores ciphertext and reads nothing.

Without mirrors, every member's device holds a handle's full history once caught up, so any member
online serves it, to a joiner too. With mirrors, a device may hold only part of a handle; the mirror
holds it all.

```js
import BlindPeer from 'blind-peer'
import b4a from 'b4a'

const mirror = new BlindPeer('./mirror-store')
await mirror.listen()
console.log(b4a.toHex(mirror.publicKey)) // your mirrorKey
```

The key lives in `./mirror-store`: keep that directory, and do not hand the mirror a swarm of your
own. A swarm with no keyPair gets a new key every restart, which breaks every app's `mirrors`.
`services/mirror` in this repo runs one in a container.

Joins go through the mirror too:

- A join waits there until a member device comes online, and the member's answer waits there for the
  joiner.
- The invite names no mirrors: each side uses its own, so give every device the same `mirrors`.
- If more than 32 people join while no member device is online, the mirror passes on the 32 most
  recent; the rest go through once joiner and member are online together.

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

## Push while the app is dead

A member's phone learns of new data while the app is not running, through the platform's push
service, without any server reading the data.

Declare `push` on the refs that should notify, in the
[schema](schema.md#push-a-notification-on-a-write):

```js
const schema = {
  room: {
    profile: t.single({ name: t.string }),
    messages: t.collection({ text: t.string }, { push: true })
  }
}
```

Every write to such a ref pushes to every member's device, with their app running or dead:

```js
await cero.put(room.messages, { text: 'dinner at 8?' })
```

### What to run

Run `services/push` with the app's Firebase credentials. Set `PUSH_GATEWAY_KEY` on the mirror
to the public key the gateway logs. To run both together, enable the optional `push` profile in
`services/mirror`. Each service's README covers setup.

The mirror tells the gateway a handle has new data. The gateway asks Firebase to wake the
members' devices. The data stays encrypted. Firebase sees which devices follow a topic.

### The app while it runs

Pass the platform's messaging service to the UI client.

```js
import { cero } from './spec/client.js'
import messaging from '@react-native-firebase/messaging'
import { firebase } from '@cero-base/cero/push/firebase'

const me = await cero(ipc, { push: firebase(messaging()) })
```

That is the app's whole part while it runs. Cero subscribes the device to pushes for each handle it
belongs to, stops when the handle is left, and when a push arrives syncs that handle first. Many
writes in a row are one push.

### The app while it is dead: the show handler

While the app is dead the OS runs a small worker instead, the notifications worker of the
[`expo-bare-kit`](https://github.com/holepunchto/expo-bare-kit) plugin. Cero verifies the push and
opens the row it carries; the show handler, the function the app gives `push`, says what the
notification reads. The worker's whole code:

```js
// worklets/push.js, the push worker; spec as the worker imports it
import { push } from '@cero-base/cero/push'
import { spec } from './spec.js'

export default push(spec, ({ name, ref, row }) => {
  if (ref !== 'messages') return // only messages notify
  return { title: name, body: row?.text ?? 'New message' }
})
```

The worker reads the store the app wrote. The app's notification extension adds where it is to the
message it hands the worker: `storage`, the directory `cero()` opened, and `storageKey` in base64
when the app encrypts its local store. On iOS that directory is in the app group the app and its
extension share.

The show handler gets `{ id, type, name, newer, ref, row }`, what `verify` from `@cero-base/cero/push` gives the running
app: the handle, its name, the ref the write hit and `row`, the row the write put, `null` when it
was too big to ride along. It answers one of three ways:

| It returns        | The worker answers | The device              |
| ----------------- | ------------------ | ----------------------- |
| `{ title, body }` | `{ title, body }`  | shows that notification |
| nothing           | `{}`               | shows nothing           |
| throws            | `{}`               | shows nothing           |

An answer with no `title` is the app's extension's to drop: the plugin's own extension shows the
notification as it came.

A forged push, one about a handle this device is not in, or one from a device that may not write to
the handle, a removed member's or a reader's, never reaches the handler. Who may write is what this
device saw the last time it had the handle open, so a handle never opened here shows no push. After
the app upgrades from a release of Cero that did not check who may write, every handle shows no push
until the user has opened it once on the upgraded app. The handler is the app's: its strings live
with the app's other strings and translate with them. Without a handler `push` throws `INVALID`.

For a push flow of your own: `status.topic` on a handle is the string to subscribe, `me.topics`
lists them all, `verify(me, payload)` from `@cero-base/cero/push` verifies a push's bytes into
`{ id, type, name, newer, ref, row }` or `null`, and `receive(dir, spec, payload)` from
`@cero-base/cero/push` does the same from a closed app's storage. A messaging service is any object
with `subscribe(topic)`, `unsubscribe(topic)` and `on('push', fn)`.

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

A handle closed on this device syncs once it opens again. With a pulse service, a device hears
when another device writes in a handle it is in, open or closed, and brings that handle up to date
in the background, with no open by the app. Run the service, then add the `pulse` extension:

```js
// extensions.js; pulseKey from your service below
import { bundled, pulse } from '@cero-base/cero/extensions'

export const extensions = [...bundled, pulse(pulseKey)]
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

- A write made on the device is told to the service, at most once every 100 ms per handle. One
  made while the service is down, or while the device is offline, is told once it can be, after a
  restart too.
- A write another device made in a handle closed here wakes that handle: it opens in the
  background until a write from another device lands in it, or 10 s pass, then is let go of, as
  `cero.close` does, at most 4 handles at a time. A handle open here is ranked first, as
  `cero.activate` does. A notice no device serves within those 10 s is given up: the handle syncs
  when it is next written in, or opened.
- A device that was offline, or whose app was not running, hears of the last write in each of its
  handles as it connects again, and wakes up to 32 of them. The others sync when they are next
  written in, or opened.
- Writes, opens and closes never wait for the service. It pauses with `cero.suspend` and picks up
  again with `cero.resume`.

It is a notice, a best effort: one may come late or twice, and a handle's data comes from its sync
as always.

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
own: a device whose clock runs that far ahead is not heard. `services/pulse` in this repo runs one
in a container; its README has the setup.

## Sync nearby over Bluetooth

```js
const me = await cero('./data', spec, { channel: 'my-app' })

await cero.discover(me) // the app's Bluetooth setting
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
