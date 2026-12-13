# Calls

[Docs](README.md) · Previous: [Extensions](extensions.md) · Next: [How it works](how-it-works.md)

The `calls()` extension puts calls in your handles: start one and ring the members you name, talk
and see each other, share a screen, see who is on it and what they muted, turn one down, leave it
or end it for everyone. Every device on a call agrees on who is on it, because the call is rows in
the handle that every device writes under the same rules. Audio and video travel between the
devices directly, or through one of your relays, with no media server.

## Add it

```js
// extensions.js
import { bundled, calls } from '@cero-base/cero/extensions'

export const extensions = [...bundled, calls()]
```

Every handle type of your schema gets calls; `calls({ types: ['room'] })` gives them to the types
named only, and a name that is no handle type fails the build with `INVALID`. Each of those types
gets `calls` and `participants`, the actions that write them, and the device gets `me.local.rings`
and `me.local.lines`.
Rebuild the spec: like any schema change, it raises the app's contract once. On a handle without
calls, `cero.calls.dial` is `INVALID`.

## Make a call

```js
// in the UI; room from cero.open; ana is a row of room.members
const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true })
const line = await cero.calls.dial(room, { to: [ana.id], stream })
for await (const { data } of cero.watch(line.peers)) {
  render(data) // the other devices on the call, each with its stream
}
```

`cero.calls.dial(room, { to })` joins the call going in the room, or starts one, ringing the members `to`
names by id, or every other member who may write without it. With a call going, `to` rings those
members too. The same room gives the same line until it closes; two rooms give two lines, so a
device can be on two calls, and one call at a time is your app's rule to keep, if it wants one.
`stream` is your camera and microphone, as your platform gives it: Cero never opens a camera, and
never turns on a track you turned off; only `cero.calls.mute(lane, false)` turns a lane on. A kind the stream has
no track of turned on starts muted: the others see it so from the first moment. A
reader cannot dial: `NOT_WRITABLE`. A room still at a version of your app from before calls has
none yet: `UNSUPPORTED`, until an owner's or an admin's device on the new build opens it. `to` that is not a list of ids, or a `stream` that is no
`MediaStream`, is `INVALID`, and an id that is no member of the room `UNKNOWN`.

`dial` decides on what this device sees: a call with another device heard on it is joined, any
other started. Devices that dial at the same moment end on one call, whichever of them started it
or joined it. When the call it joined turns out to have ended first, the join is refused on every
device: this device's `onerror` gets `REFUSED`, its line closes, and nothing rings.

`line.peers` lists the other devices on the call, one row each:

| Field          | Is                                                                                  |
| -------------- | ----------------------------------------------------------------------------------- |
| `id`           | the device, as `room.devices` lists it                                              |
| `member`       | its member id: one member on two devices is two rows                                |
| `audio`        | `false` while that device's microphone is muted                                     |
| `video`        | `false` while its camera is muted                                                   |
| `sharing`      | `true` while that device shares a screen                                            |
| `stream`       | its camera and microphone, a `MediaStream`, while connected; `null` otherwise       |
| `screen`       | the screen it shares, a `MediaStream`, while connected; `null` when it shares none  |
| `connected`    | `true` while its media reaches this device; `false` while it connects or reconnects |
| `reconnecting` | `true` while it is not reached but was before, since it came on the call            |
| `level`        | 0 while nothing is heard from it, 1 to 3 by how loud it says it speaks              |

Show `stream` in a `<video>` with `srcObject`, or an `RTCView` on React Native. A device whose link
drops stays in `line.peers` with `connected: false` and no media, and comes back on its own: a
dropped link is no leave. A connection not up 5 seconds after its offer, or 2 seconds after it
dropped, is started over by the side that offers. That includes a device whose app is in the background: a suspended app
holds no connection, and its media is back once it resumes. In a worker with no UI, `stream` and
`screen` are `null`, and `connected` says whether this device holds a connection to that one.

Each device reads its own microphone ten times a second, from its WebRTC, and tells the others its
`level` when it changes: it rises at once, falls a step at a time and holds at 1 for half a second.
The app hears of a level as it arrives, then ten times a second at most.
The cost is the same on a call of two or of twenty. A muted device, or one whose WebRTC runs
nowhere, says 0.

With `changes: true`, a device joining is a change with `prev: null`, one leaving a change with
`next: null`, a mute a change of `audio` or `video`, media coming or going a change of `stream`,
`screen` or `connected`, and a voice rising or falling a change of `level`. A new watch starts with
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
    await cero.calls.decline(room, ring, 'busy')
  }
  break
}
```

`me.local.rings` holds one row for each room whose call rings this device:
`{ id, type, name, by, at, until }`, where `id` is the room's id, `by` the member who rang this
one, `at` when, and `until` when it stops ringing. A call rings a device while the room is open on
it, the call rang its member, the one who rang is on it, and no device of that member has joined or
turned it down. It rings for 45 seconds from when this device first sees it, on its own clock, and
not at all when it rang more than 2 minutes before this device first sees it.

`cero.calls.decline(room, ring, reason)` turns the call down for your member: your devices stop ringing, the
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

| `room.calls` | Is                                                                      |
| ------------ | ----------------------------------------------------------------------- |
| `by`         | the member who started it, at `createdAt`                               |
| `rung`       | `{ [member]: { by, at } }`: whom it rang, who rang them and when        |
| `denied`     | `{ [member]: reason }`: who turned it down, and why                     |
| `ended`      | when it ended, `0` while it goes on                                     |
| `endedBy`    | who ended it or left last, `null` when it ended over its ghosts         |
| `answered`   | `true` once another member joined; `false` on an ended call: nobody did |

| `room.participants`        | Is                                                                          |
| -------------------------- | --------------------------------------------------------------------------- |
| `id`                       | the device                                                                  |
| `call`                     | the call's id                                                               |
| `member`                   | the device's member                                                         |
| `audio`, `video`, `screen` | its microphone, camera and shared screen, each on or off                    |
| `at`                       | when it last joined, beat or changed a flag                                 |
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
import { cero } from '@cero-base/cero/client'

// ipc: the UI's end of the pipe to the worker; spec from build()
const me = await cero(ipc, spec, { webrtc: require('react-native-webrtc') })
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

**React Native**, `react-native-webrtc` 155.0.1, as a patch to the package (with `patch-package`,
for example). On Android, in `android/src/main/java/com/oney/WebRTCModule/WebRTCModule.java`, give
the factory options that ignore no adapter:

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
