# Calls

[Docs](README.md) · Previous: [Extensions](extensions.md) · Next: [How it works](how-it-works.md)

Use `cero.calls.dial(room)` to start or join a call. It returns a **line**, the connection
for this device. Call and participant rows sync through the room. Camera, microphone and
screen streams stay in the UI. Media travels between devices directly or through a relay.

| Question                            | Read or watch                                         |
| ----------------------------------- | ----------------------------------------------------- |
| Which calls are ongoing?            | `room.calls` with `{ endedAt: 0 }`                    |
| What is the status of my call?      | `line.call`                                           |
| Which remote devices are connected? | `line.peers` with `{ status: cero.STATUS.CONNECTED }` |
| Who is calling me?                  | `me.local.rings`                                      |

[Join a call](#make-a-call) · [Watch a call](#follow-a-call) · [Mute and share](#mute-and-share) · [Leave or end](#leave-or-end)

## Add it

```js
// extensions.js
import { bundled, calls } from '@cero-base/cero/extensions'

export const extensions = [...bundled, calls()]
```

Add `extensions.js` beside `build.js` and rebuild the spec.

```js
await build('./spec', schema, { extensions: '../extensions.js' })
```

`calls()` enables calls for all handle types. Use `calls({ types: ['room'] })` to enable
one type. The extension adds `calls` and `participants` to each enabled handle, plus
`me.local.rings` and `me.local.lines` on this device. An unknown type fails the build
with `INVALID`. Dialing a handle without the extension also returns `INVALID`.

## Make a call

```js
// in the UI; room from cero.open; ana is a row of room.members
const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true })
const line = await cero.calls.dial(room, { to: [ana.id], stream })
for await (const { data } of cero.watch(line.peers)) {
  render(data) // the other devices on the call, each with its stream
}
```

- **Who rings?** Pass member IDs in `to`. Omit it when starting a call to ring the other
  members who can write. During a call, pass `to` to ring additional members.
- **Who controls the camera?** Your app requests media. Cero starts a lane muted if it has
  no enabled track. Use `cero.calls.mute(line.audio, false)` to unmute the microphone.
- **Can one device join two calls?** Calling `dial` again in the same room returns the same
  open line. Different rooms have separate lines. Your UI can limit the user to one at a time.
- **What if two devices dial at once?** Both converge on one call. If the call ended before
  a join could complete, the line closes and `onerror` receives `REFUSED`.

| Error          | What to check                                                                     |
| -------------- | --------------------------------------------------------------------------------- |
| `NOT_WRITABLE` | Readers cannot dial. Check your role.                                             |
| `UNSUPPORTED`  | An owner or admin must open this room with the updated build.                     |
| `INVALID`      | Check that `to` is an array of IDs and `stream` is a `MediaStream` when supplied. |
| `UNKNOWN`      | One of the IDs is not a member of the room.                                       |

## Follow a call

`line.call` is the current call row. `line.peers` lists the other devices on that call.
To list ongoing calls in a room before joining, query `room.calls`.

```js
const { RINGING, ANSWERED, CONNECTED } = cero.STATUS
const { data: ongoing } = await cero.get(room.calls, { status: [RINGING, ANSWERED] })
const { data: current } = await cero.get(line.call)
const { data: connected } = await cero.get(line.peers, { status: CONNECTED })
```

`{ endedAt: 0 }` also selects ongoing calls. To react only when a call enters the answered list,
skip the initial snapshot and check which rows entered. When a call ends, its change has `next: null`.

```js
const answered = cero.watch(room.calls, { status: cero.STATUS.ANSWERED, changes: true })
for await (const { changes, reset } of answered) {
  if (reset) continue
  for (const { prev, next } of changes) {
    if (!prev && next) showAnswered(next)
  }
}
```

Each row of `line.peers` represents one remote device.

| Field      | Is                                                                                 |
| ---------- | ---------------------------------------------------------------------------------- |
| `id`       | the device id in `room.devices`                                                    |
| `memberId` | the member who owns the device. Two devices give two rows                          |
| `audio`    | `false` while that device's microphone is muted                                    |
| `video`    | `false` while its camera is muted                                                  |
| `sharing`  | `true` while that device shares a screen                                           |
| `stream`   | its camera and microphone, a `MediaStream`, while connected; `null` otherwise      |
| `screen`   | the screen it shares, a `MediaStream`, while connected; `null` when it shares none |
| `status`   | `cero.STATUS.CONNECTING`, `CONNECTED` or `RECONNECTING`                            |
| `level`    | 0 while nothing is heard from it, 1 to 3 by how loud it says it speaks             |

Show `stream` in a `<video>` with `srcObject`, or an `RTCView` on React Native. A device whose link
drops stays in `line.peers` with `status: cero.STATUS.RECONNECTING` and no media.
A connection still down 5 seconds after its offer, or 2 seconds after it
dropped, is started over by the side that offers. That includes a device whose app is in the background: a suspended app
holds no connection, and its media is back once it resumes. In a worker with no UI, `stream` and
`screen` are `null`. In that process `status` reports the transport connection.

Each device reads its own microphone ten times a second, from its WebRTC, and tells the others its
`level` when it changes: it rises at once, falls a step at a time and holds at 1 for half a second.
The app hears of a level as it arrives, then ten times a second at most.
The cost is the same on a call of two or of twenty. A muted device, or one whose WebRTC runs
nowhere, says 0.

With `changes: true`, a device joining is a change with `prev: null`, one leaving a change with
`next: null`, a mute a change of `audio` or `video`, media coming or going a change of `stream`,
`screen` or `status`, and a voice rising or falling a change of `level`. A new watch starts with
everyone on the call.

## Mute and share

```js
await cero.calls.mute(line.audio) // or line.video
await cero.calls.mute(line.audio, false) // back on

const screen = await navigator.mediaDevices.getDisplayMedia({ video: true })
await cero.calls.share(line.screen, screen) // beside the camera
await cero.calls.share(line.screen, null)

await cero.calls.share(line, other) // another camera and microphone, in place of the ones before
await cero.calls.share(line, null) // send none, and stay on the call

const { data: on } = await cero.get(line.audio) // true while your microphone is on
```

A mute turns the track off on this device at once, so nothing more leaves it, and every device on
the call sees the flag in `line.peers`. A lane is sent only while this device's row shows it
on, so a flag turned off from anywhere stops its track. Anything but `line.audio` or `line.video` is `INVALID`.

Read a lane with `cero.get` or `cero.watch` for what your buttons say: `line.audio` and
`line.video` are `true` while your microphone and camera are on, `line.screen` while you share a
screen. They come from this device's row on the call, so a window that reloads shows what the call
has. On a closed line each is `null`.

`cero.calls.share(line.screen, stream)` shows a screen beside the camera: the others get it as `screen`.
`cero.calls.share(line, stream)` replaces the camera and microphone, and keeps the mutes on the new
tracks. Passing `null` to `cero.calls.share` stops sending. Your tracks stay as they are, so stop them yourself when you
are done with them, and call `cero.calls.share(line.screen, null)` when the user stops a screen share from
the browser's own control. None of them renegotiates or interrupts the call. A share target that
is not a line or `line.screen`, or a `stream` that is no `MediaStream`, is `INVALID`. In a worker
with no UI, `share` does nothing.

## Leave or end

```js
if (endForEveryone) await cero.calls.end(line)
else await cero.calls.leave(line)
```

A call ends when no device is left on it, or when a device on it ends it. Then every line of it
closes: its watches of `line.peers` finish, its connections close, and `line.signal` fires. Only a
device on the call ends it (`REFUSED` otherwise); a `before` hook on `me.room.callEnd` narrows that
further. Two ends at once end it once, and report nothing.

A line keeps its room open until it closes. Closing the app with `cero.close(me)` leaves its calls
first. A member who leaves the room, is removed from it or is made a reader, and a device removed
from it, are off the call as the change lands, on every device.
`cero.calls.end`, `cero.calls.mute`, and `cero.calls.share` on a closed line are
`CLOSED`.

## Ring

```js
// Handle the ring for the open room.
for await (const { data } of cero.watch(me.local.rings)) {
  const ring = data.find((row) => row.id === room.id)
  if (!ring) continue
  if (await answer(ring)) {
    const line = await cero.calls.dial(room, { stream })
    showCall(line)
  } else {
    await cero.calls.decline(room, ring, { reason: 'busy' })
  }
  break
}
```

`me.local.rings` holds one row for each room whose call rings this device:
`{ id, type, name, rungBy, rungAt, expiresAt }`. The id identifies the room. `rungBy` identifies the
caller and `rungAt` records when they rang. `expiresAt` is the local deadline. A call rings while the room is open on
it, the call rang its member, the one who rang is on it, and no device of that member has joined or
turned it down. It rings for 45 seconds from when this device first sees it, on its own clock, and
not at all when it rang more than 2 minutes before this device first sees it.

`cero.calls.decline(room, ring, { reason })` turns the call down for your member: your devices stop ringing, the
call goes on for the others, and its row in `room.calls` shows who turned it down and why. When
every member it rang turns it down before anyone answers, it ends.

## A device that goes quiet

A device on a call writes a beat every 5 minutes, none while the app is suspended, and one at once
when it comes back or finds its own row stale. One silent for 11 minutes by this device's clock is a
ghost: it leaves `line.peers` here, and this device lets its connection go. Nobody's leave ends a
call for its ghosts; the call ends when its last device leaves, and a `dial` onto a call with only
ghosts on it ends that call and starts a new one. A device whose clock is more than 11 minutes off
can take a live call for one of ghosts.

A device back from a crash calls `dial` again. With another device heard on its call, it takes up
its place there with a join: its mutes stay as its row has them, a screen it shared is cleared, and
the others reach it by the same key, so their connections to it come back on their own. With
nobody else heard on it, it leaves that call and starts a new one, which rings again.

## After a crash

```js
// at launch, with no room opened
for await (const { data } of cero.watch(me.local.lines)) askAbout(data) // [{ id, type, name }]

// the person joins the call again
const room = await cero.open(me.room, { id })
const line = await cero.calls.dial(room, { stream })

// or leaves it
await cero.call(room.callLeave)
```

`me.local.lines` holds one row for each room this device holds a seat in on a call: `id` the
room's, its `type` and its `name`. A device on a call is listed, and one that left, or whose call
ended, is not. An app that crashed left no leave, so its room stays listed: read the list at
launch and ask the person whether to join the call again or leave it. Cero does neither on its
own. It opens the rooms listed, so the list follows their calls with no room opened by your app:
a call that ended while the app was away drops off the list once that room syncs.

## The rows

Read them with `cero.get` and `cero.watch` for a call log. A write to them from the app is
`REFUSED`: only the verbs above and the extension's actions change them.

| `room.calls` | Is                                                                                                                |
| ------------ | ----------------------------------------------------------------------------------------------------------------- |
| `createdBy`  | the member who started the call at `createdAt`                                                                    |
| `rung`       | `{ [member]: { by, at } }`: whom it rang, who rang them and when                                                  |
| `denied`     | `{ [member]: reason }`: who turned it down, and why                                                               |
| `endedAt`    | when the call ended, or `0` while it is ongoing                                                                   |
| `endedBy`    | who ended it or left last, `null` when it ended over its ghosts                                                   |
| `status`     | `RINGING` before another member joins, `ANSWERED` during the call, then `ENDED` if answered or `MISSED` otherwise |

| `room.participants`        | Is                                                                          |
| -------------------------- | --------------------------------------------------------------------------- |
| `id`                       | the device                                                                  |
| `callId`                   | the call id                                                                 |
| `memberId`                 | the member who owns the device                                              |
| `audio`, `video`, `screen` | its microphone, camera and shared screen, each on or off                    |
| `seenAt`                   | when it last joined, sent a heartbeat or changed a flag                     |
| `key`                      | the key the others reach it by on this room's calls, the same on every dial |

## In a UI

The media runs in the UI, with the WebRTC the UI has: a window's own on desktop and in a browser,
`react-native-webrtc` on a phone. The worker holds the connections to the other devices and a
local port for each, and the UI's WebRTC sends to that port only, so no STUN or TURN server is
involved. A UI calls the same verbs through `@cero-base/cero/client`: the worker joins the call,
and the line the UI gets reads the worker's, its peers and its signal included. A `MediaStream`
never leaves the UI. A page that reloads or goes away leaves the calls it dialed, as it lets go of
the handles it held.

React Native hands its WebRTC over once, when it connects:

```js
import { cero } from './spec/client.js'

// ipc: the UI's end of the pipe to the worker; spec from build()
const me = await cero(ipc, { webrtc: require('react-native-webrtc') })
```

A window passes nothing. Where Cero runs in the UI itself, `cero(dir, spec, { webrtc })` takes the
same option.

### Two platform switches

Stock WebRTC ignores the loopback address, which the media goes through. Each platform needs it on.

**Electron**, in the main process, before the app is ready:

```js
import { app } from 'electron'

app.commandLine.appendSwitch('allow-loopback-in-peer-connection')
```

**React Native**. The mobile example patches `react-native-webrtc` 155.0.2.
On Android, allow all adapters in
`android/src/main/java/com/oney/WebRTCModule/WebRTCModule.java`.

```diff
+        PeerConnectionFactory.Options factoryOptions = new PeerConnectionFactory.Options();
+        factoryOptions.networkIgnoreMask = 0;
+
         mFactory = PeerConnectionFactory.builder()
+                           .setOptions(factoryOptions)
                            .setAudioDeviceModule(adm)
```

On iOS, in `ios/RCTWebRTC/WebRTCModule.m`, right after the factory is made:

```diff
         _peerConnectionFactory = [[RTCPeerConnectionFactory alloc] initWithEncoderFactory:encoderFactory
                                                                            decoderFactory:decoderFactory
                                                                               audioDevice:audioDevice];
+        RTCPeerConnectionFactoryOptions *factoryOptions = [[RTCPeerConnectionFactoryOptions alloc] init];
+        factoryOptions.ignoreLoopbackNetworkAdapter = NO;
+        [_peerConnectionFactory setOptions:factoryOptions];
```

Then rebuild the native app. A browser offers no such switch: calls with media need Electron or a
native app.

## Next

- [Extensions](extensions.md) for hooks on `me.room.callEnd` and the other actions.
- [API reference](api.md#calls) for every call and its errors.
