# Calls

[Docs](README.md) · Previous: [Extensions](extensions.md) · Next: [How it works](how-it-works.md)

`cero.calls.dial(room)` starts or joins a voice or video call and returns a **line**, this device's
connection to it. Call and participant rows sync through the room. Camera, microphone and screen
streams stay in the UI. Media goes between devices directly or through a
[relay](network.md#connect-through-a-relay).

| Question                      | Read or watch                                         |
| ----------------------------- | ----------------------------------------------------- |
| Which calls are going on?     | `room.calls` with `{ endedAt: 0 }`                    |
| What is the state of my call? | `line.call`                                           |
| Who is connected with me?     | `line.peers` with `{ status: cero.STATUS.CONNECTED }` |
| Who is calling me?            | `me.local.rings`                                      |

[Join a call](#make-a-call) · [Watch a call](#follow-a-call) · [Mute and share](#mute-and-share) · [Leave or end](#leave-or-end)

## Add it

Turn on calls with the `calls` [extension](extensions.md).

```js
// extensions.js
import { bundled, calls } from '@cero-base/cero/extensions'

export const extensions = [...bundled, calls()]
```

Add `extensions.js` beside `build.js` and rebuild the spec.

```js
await build('./spec', schema, { extensions: '../extensions.js' })
```

`calls()` enables calls for every [handle](handles.md) type. `calls({ types: ['room'] })` enables
one. It adds `calls` and `participants` to each enabled handle, plus `me.local.rings` and
`me.local.lines` on this device. An unknown type fails the build with `INVALID`. Dialing a handle
without calls also throws `INVALID`.

## Make a call

Get the camera and microphone, then dial.

```js
// in the UI; room from cero.open; ana is a row of room.members
const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true })
const line = await cero.calls.dial(room, { to: [ana.id], stream })
for await (const { data } of cero.watch(line.peers)) {
  render(data) // the other devices on the call, each with its stream
}
```

- **Who rings?** Pass member IDs in `to`. Without it, a new call rings every other member who can
  write. During a call, pass `to` to ring more members.
- **Who controls the camera?** Your app gets the media. If the stream has no enabled audio or
  video track, that one starts muted. Use `cero.calls.mute(line.audio, false)` to unmute.
- **Can one device join two calls?** Dialing the same room again returns its open line. Different
  rooms have separate lines. Your UI can allow one at a time.
- **What if two devices dial at once?** They end up on one call. If the call ended before a join
  could finish, the line closes and `onerror` receives `REFUSED`.

| Error          | What to check                                                        |
| -------------- | -------------------------------------------------------------------- |
| `NOT_WRITABLE` | Readers cannot dial. Check your role.                                |
| `UNSUPPORTED`  | An owner or admin must open this room with the updated build.        |
| `INVALID`      | `to` must be an array of IDs, and `stream` a `MediaStream` if given. |
| `UNKNOWN`      | One of the IDs is not a member of the room.                          |

## Follow a call

**Before joining**, show ongoing calls. The filter includes ringing and answered calls.
`renderCalls` and `renderPeers` stand for your UI.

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

Call `active.destroy()` and `peers.destroy()` when the screen closes. This does not
[leave the call](#leave-or-end).

**Notify once when a call is answered.** Skip the first list and look for rows entering the
filter. A call leaving the list has `next: null`.

```js
const answered = cero.watch(room.calls, { status: cero.STATUS.ANSWERED, changes: true })
for await (const { changes, reset } of answered) {
  if (reset) continue
  for (const { prev, next } of changes) {
    if (!prev && next) showAnswered(next)
  }
}
```

Each `line.peers` row is another device on the call.

| Field      | Is                                                        |
| ---------- | --------------------------------------------------------- |
| `id`       | the device id in `room.devices`                           |
| `memberId` | the member who owns the device. Two devices give two rows |
| `audio`    | `false` while its microphone is muted                     |
| `video`    | `false` while its camera is muted                         |
| `sharing`  | `true` while it shares a screen                           |
| `stream`   | its camera and microphone as a `MediaStream`, or `null`   |
| `screen`   | the screen it shares as a `MediaStream`, or `null`        |
| `status`   | `cero.STATUS.CONNECTING`, `CONNECTED` or `RECONNECTING`   |
| `level`    | how loud it speaks, from 0 (silent) to 3                  |

Render `stream` and `screen` with `video.srcObject` or React Native's `RTCView`. Both are `null`
while it is disconnected, and always in a worker, where `status` shows only the connection.

<details>
<summary>Reconnections, voice levels and changes</summary>

- A device that drops stays in the unfiltered list as `RECONNECTING`, without media. Cero retries
  after five seconds if media never connects, or two seconds after a drop. A suspended app
  reconnects on resume.
- Each device measures its microphone ten times a second and shares only changes. The level rises
  at once, falls step by step, and holds at 1 for half a second. Muted devices and devices without
  WebRTC report 0.
- With `changes: true`, compare `prev` and `next` to see changes to media, mute, sharing,
  connection status or level. See [Follow changes](data.md#follow-changes).

</details>

## Mute and share

Give the person mute and screen-share buttons.

```js
await cero.calls.mute(line.audio) // mute now
await cero.calls.mute(line.audio, false) // unmute
const { data: micOn } = await cero.get(line.audio)
```

Muting `line.audio` or `line.video` turns the track off at once. Other devices see the change in
`line.peers`. For button state, watch `line.audio`, `line.video` or `line.screen`: `true` while on,
`false` while off, `null` after the line closes.

**Share a screen alongside the camera** from the UI. Stop sharing when the browser's own control
ends the capture.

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

`await cero.calls.share(line, stream)` replaces the camera and microphone and keeps mute settings.
Pass `null` to stop sending both and stay on the call. A wrong target or stream throws `INVALID`.
In a worker with no UI, `share` does nothing.

## Leave or end

Leave the call, or end it for everyone.

```js
if (endForEveryone) await cero.calls.end(line)
else await cero.calls.leave(line)
```

A call also ends when its last device leaves. Then every line of it closes: watches of
`line.peers` finish, connections close, and `line.signal` aborts.

Only a device on the call can end it. Anyone else gets `REFUSED`. A `before`
[hook](data.md#react-to-writes) on `me.room.callEnd` can narrow that further. Two ends at once end
the call once, with no error.

- A line keeps its room open until it closes.
- `cero.close(me)` leaves every call first.
- A member who leaves the room, is removed or becomes a reader drops off the call on every device.
  So does a device removed from the room.
- `cero.calls.end`, `cero.calls.mute` and `cero.calls.share` on a closed line throw `CLOSED`.

## Ring

Answer or decline an incoming call.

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

Each ring has the room (`id`, `type`, `name`), the caller (`rungBy`), the ring time (`rungAt`) and
when it stops here (`expiresAt`).

- Rings come only for rooms open on this device, while the caller is still on the call. A ring
  lasts 45 seconds from first sight. Cero ignores rings over two minutes old.
- Answering or declining stops the ring on all your devices. Declines appear in `room.calls` with
  the reason. If everyone declines before anyone answers, the call ends.

## A device that goes quiet

Each device on a call checks in every five minutes. It pauses in the background and checks in on
resume, or at once when its last one is over five minutes old.

After 11 minutes of silence, other devices drop it from `line.peers` and close the connection. If
live devices disappear, check the system clock. Dialing a call where every other device is quiet
ends it and starts a new one.

## After a crash

Cero lists unfinished calls in `me.local.lines`. Let the person rejoin or leave. `renderLines`
draws a list of rooms.

```js
const lines = cero.watch(me.local.lines)
lines.on('error', (err) => console.error(err.code))
lines.on('data', ({ data }) => renderLines(data)) // [{ id, type, name }]
```

Open the room the person picks and run their choice.

```js
const room = await cero.open(me.room, { id })
if (rejoin) {
  const line = await cero.calls.dial(room, { stream })
  showCall(line)
} else {
  await cero.call(room.callLeave)
}
```

Cero opens listed rooms on launch so they sync. A call that ended meanwhile leaves the list after
sync. Rejoining a live call keeps mute settings and stops the old screen share. If no other device
is on it, dialing starts a new call and rings again.

## The rows

Read them with `cero.get` and `cero.watch` for a call log. Only the verbs above and the extension's
actions change them. Other writes get `REFUSED`.

| `room.calls` | Is                                                      |
| ------------ | ------------------------------------------------------- |
| `createdBy`  | the member who started the call at `createdAt`          |
| `rung`       | `{ [member]: { by, at } }`: who was rung, by whom, when |
| `denied`     | `{ [member]: reason }`: who declined, and why           |
| `endedAt`    | when the call ended, or `0` while it is going on        |
| `endedBy`    | who ended it or left last, or `null`                    |
| `status`     | `RINGING`, `ANSWERED`, `ENDED` or `MISSED`              |

A call is `RINGING` until another member joins, then `ANSWERED`. It ends as `ENDED`, or `MISSED`
if nobody answered. `endedBy` is `null` when every device on the call went quiet.

| `room.participants`        | Is                                                       |
| -------------------------- | -------------------------------------------------------- |
| `id`                       | the device                                               |
| `callId`                   | the call id                                              |
| `memberId`                 | the member who owns the device                           |
| `audio`, `video`, `screen` | its microphone, camera and shared screen, each on or off |
| `seenAt`                   | when it last joined, checked in or changed a setting     |
| `key`                      | its connection key for this room's calls                 |

## In a UI

WebRTC runs in the UI, and the worker connects the devices. Reloading or closing the page leaves
the calls it dialed.

Browsers and desktop windows use their built-in WebRTC. In React Native, pass it once when
connecting to the worker.

```js
import { cero } from './spec/client.js'

// ipc: the UI's end of the pipe to the worker; spec from build()
const me = await cero(ipc, { webrtc: require('react-native-webrtc') })
```

For an in-process app, pass the same option to `cero(dir, spec, { webrtc })`.

### Two platform switches

Stock WebRTC ignores the loopback address, which call media goes through. Turn it on for each
platform.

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

Then rebuild the native app. Browsers offer no such switch, so calls with media need Electron or a
native app.

## Next

- [Extensions](extensions.md) for hooks on `me.room.callEnd` and the other actions.
- [API reference](api.md#calls) for every call and its errors.
