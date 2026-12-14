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

**Before joining**, show ongoing calls. The filter includes ringing and answered calls.
`renderCalls` and `renderPeers` below are your UI functions.

```js
const active = cero.watch(room.calls, { endedAt: 0 })
active.on('error', (err) => console.error(err.code))
active.on('data', ({ data }) => renderCalls(data))
```

**After dialing**, read the call row and show connected devices. Each update replaces the list.

```js
const { data: current } = await cero.get(line.call)
const peers = cero.watch(line.peers, { status: cero.STATUS.CONNECTED })
peers.on('error', (err) => console.error(err.code))
peers.on('data', ({ data }) => renderPeers(data))
```

Call `active.destroy()` and `peers.destroy()` when the screen closes.
[Leaving the call](#leave-or-end) is a separate action.

**Notify once when a call becomes answered.** Skip the initial list and look for
rows entering the filter. A call leaving the list has `next: null`.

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

Render `stream` with `video.srcObject` or React Native's `RTCView`. Media stays in the UI.
A worker sees `null` streams and the transport connection status.

<details>
<summary>Reconnections, voice levels and changes</summary>

- A disconnected device stays in the unfiltered list as `RECONNECTING` without media. The offering side retries after five seconds without a connection or two seconds after a drop. A suspended app reconnects on resume.
- Devices sample their own microphone ten times per second and send only level changes. The level rises immediately, falls gradually and holds at 1 for half a second. Muted devices and devices without WebRTC report 0.
- With `changes: true`, check `prev` and `next` for changes to media, mute flags, sharing, connection status or voice level. See [Follow changes](data.md#follow-changes).

</details>

## Mute and share

```js
await cero.calls.mute(line.audio) // mute now
await cero.calls.mute(line.audio, false) // unmute
const { data: micOn } = await cero.get(line.audio)
```

Mute `line.audio` or `line.video` to disable the track immediately. Other devices see
the new flag in `line.peers`. Watch `line.audio`, `line.video` or `line.screen` for button
state. Each returns `true` while active and `null` after the line closes.

**Share a screen alongside the camera** in the UI. Stop sharing when the browser's
own control ends the capture.

```js
const screen = await navigator.mediaDevices.getDisplayMedia({ video: true })
screen.getVideoTracks()[0].addEventListener('ended', () => {
  cero.calls.share(line.screen, null).catch((err) => console.error(err.code))
})
await cero.calls.share(line.screen, screen)
```

**Stop from your app** and release the capture tracks yourself.

```js
await cero.calls.share(line.screen, null)
for (const track of screen.getTracks()) track.stop()
```

Use `await cero.calls.share(line, stream)` to replace the camera and microphone while
preserving mute settings. Pass `null` to stop sending both and stay on the call.
Invalid targets or streams give `INVALID`. In a worker without a UI, `share` does nothing.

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

Each ring gives you the room (`id`, `type`, `name`), caller (`rungBy`), ring time (`rungAt`)
and local deadline (`expiresAt`).

- A room must be open and the caller still present. A ring lasts 45 seconds from first sight. Cero ignores rings already over two minutes old.
- Answering or declining stops the ring on all your devices. Declines appear in `room.calls` with the reason. If everyone declines before anyone answers, the call ends.

## A device that goes quiet

Devices send a heartbeat every five minutes, pause in the background and send one on
resume. A device with a stale row also sends one immediately.

After 11 minutes of silence, the local device drops the connection and hides the peer.
Check the system clock if live devices disappear. A call ends when its last device
leaves. Dialing a call with only stale devices ends it and starts a new one.

## After a crash

Cero tracks unfinished calls in `me.local.lines`. Let the user choose whether to
rejoin or leave. Here `renderLines` draws a list of rooms.

```js
const lines = cero.watch(me.local.lines)
lines.on('error', (err) => console.error(err.code))
lines.on('data', ({ data }) => renderLines(data)) // [{ id, type, name }]
```

For a selected room ID, open the room and run the chosen action.

```js
const room = await cero.open(me.room, { id })
if (rejoin) {
  const line = await cero.calls.dial(room, { stream })
  showCall(line)
} else {
  await cero.call(room.callLeave)
}
```

Cero syncs listed rooms automatically. Ended calls disappear after sync. Rejoining
a live call keeps mute settings and clears the previous screen share. If no other
device is active, dialing starts a new call and rings again.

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

A `MediaStream` stays in the UI. WebRTC sends media through a local port per peer.
The worker handles the connections without STUN or TURN. Reloading or closing the
page leaves calls it dialed.

Browsers and desktop windows use their built-in WebRTC. In React Native, pass it
once when connecting to the worker.

```js
import { cero } from './spec/client.js'

// ipc: the UI's end of the pipe to the worker; spec from build()
const me = await cero(ipc, { webrtc: require('react-native-webrtc') })
```

For an in-process app, pass the same option to `cero(dir, spec, { webrtc })`.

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
