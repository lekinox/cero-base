# chat-mobile

An iOS and Android chat app built with Expo on the [shared chat backend](../chat-backend/README.md).

## How it works

The React Native UI imports `cero` from `chat-backend/client` and connects with `cero(ipc)`. A Bare
worker on its own thread owns storage and sync, and registers the device with `isMobile: true`. Call
audio and video stay in the UI with WebRTC. Call setup and controls reach the worker over IPC.

## Run

You need Git, Node.js 22 or newer and npm, plus Xcode and an iOS simulator or Android Studio and an
Android emulator. Start the simulator or emulator, then run these commands.

```sh
git clone https://github.com/lekinox/cero-base.git
cd cero-base
npm install
npm run build -w chat-backend
```

Choose **one** platform. Each command builds the native app and launches it.

| Target          | Command                                  |
| --------------- | ---------------------------------------- |
| iOS simulator   | `npm run ios -w chat-mobile`             |
| Attached iPhone | `npm run ios -w chat-mobile -- --device` |
| Android         | `npm run android -w chat-mobile`         |

The first launch builds native dependencies and takes a while. If the app is already installed and
you only need the Metro bundler, run `npm run start -w chat-mobile`.

## Rebuild after native changes

Metro packs the worker when it starts and when a worker module changes. Expo prebuild links the Bare
runtime and native addons. When the runtime or an addon changes, run `npx expo prebuild` in
`example/chat-mobile` and rebuild the app. A stale native build can load the UI and still fail to
open the worker. The `ios` and `android` commands apply the `react-native-webrtc` patch for calls.

## Test

From the repository root, `npm test -w chat-mobile` runs the worker under Bare on a local test
network. It queues the first request with the storage path, then checks setup, device registration
and that the profile survives a worker restart.

To check the Android UI, install the release build on a disposable emulator. Create a test profile,
turn on airplane mode and enable the on-screen keyboard. From the repository root, run this with the
serial that `adb devices` shows.

```sh
npx playwright install android
ANDROID_SERIAL=emulator-5554 node e2e/android.js
```

The test creates a room, checks that **Invite** shows, sends a message with the keyboard open and
reopens the room after a cold restart. It leaves its data on the emulator.

## Files

- `index.js` — the Expo entry point. It registers the root component.
- `worklets/main.js` — the Bare worker. `start({ ipc }, ready)` reads the storage path and
  attaches `serve()` from `chat-backend` to the stream. It logs errors to `error.log` as
  structured entries, without messages or stacks.
- `src/lib/ipc.js` — starts the worker and sends it the storage folder.
- `src/hooks/use-chat.js` — calls `cero.peek(ipc)`, then connects on the same stream.
- `src/hooks/use-query.js` — `cero.watch(ref)` as a React hook.
- `src/components/call.js` — a call's tiles and buttons, using `react-native-webrtc`.
- `src/components/` — the screens: router, setup, rooms, room and settings.

## Storage

The store holds your keys. Android backup is off (`allowBackup: false` in `app.json`). On iOS the
store is in Documents, which device backups include. See [Your devices](../../docs/identity.md) for
linking and recovery.
