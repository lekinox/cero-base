# chat-mobile

React Native / Expo chat reference app built on top of [cero](../../packages/cero).

## Architecture

The React Native UI imports `cero` from `chat-backend/client` and connects with `cero(ipc)`.
The Bare worker owns storage and replication and registers the device with `isMobile: true`.
WebRTC media stays in the UI. Call signaling and controls travel over IPC.

## Run

Set up Xcode and an iOS simulator, or Android Studio and an Android emulator.
From the repository root, install dependencies and build the shared spec.

```sh
npm install
npm run build -w chat-backend
```

Choose **one** platform. These commands build the native app and launch it on your device.

| Target          | Command                                  |
| --------------- | ---------------------------------------- |
| iOS simulator   | `npm run ios -w chat-mobile`             |
| Attached iPhone | `npm run ios -w chat-mobile -- --device` |
| Android         | `npm run android -w chat-mobile`         |

If the native app is already installed and you only need Metro, use `npm run start -w chat-mobile`.

Metro bundles the worker. Expo prebuild links the Bare runtime and native addons. When either
changes, run `npx expo prebuild` from `example/chat-mobile` again and rebuild the app for your platform. A cached native
build can load the UI and still fail to open the worker. The iOS and Android launch commands apply the
`react-native-webrtc` patch for calls.

Run `npm test -w chat-mobile` from the repository root to exercise the worker under Bare on
a local test network. The test queues the first RPC request alongside the storage path
and checks setup, device registration and profile persistence after a worker restart.

To check the Android UI, install the release build on a disposable emulator, create a
test profile and put the emulator in airplane mode. Enable the on-screen keyboard.
From the repository root, use the serial shown by `adb devices`.

```sh
npx playwright install android
ANDROID_SERIAL=emulator-5554 node e2e/android.js
```

The test creates a room, checks that Invite is visible, sends a message with the keyboard
open and reopens the room after a cold restart. It leaves the test data on the emulator.

## Files

- `index.js` — Expo entry; registers the root component.
- `worklets/main.js` — the Bare worker: `start({ ipc }, ready)` boots `chat-backend` and
  attaches `serve()` to the stream. The example writes structured errors to `error.log` without messages or stacks.
- `src/lib/ipc.js` — starts the worker and sends the storage directory.
- `src/hooks/use-chat.js` — calls `cero.peek(ipc)` before connecting on the same stream.
- `src/components/call.js` — a call's tiles and buttons, over `react-native-webrtc`.
- `src/hooks/use-query.js` — `watch(ref)` as a React hook.
- `src/components/` — UI: router, setup, rooms list, room view, settings.

## Storage

The store holds your keys. Android backup is disabled (`allowBackup: false` in `app.json`).
On iOS the store sits in Documents, which device backups include. See
[Your devices](../../docs/identity.md) for linking and recovery.
