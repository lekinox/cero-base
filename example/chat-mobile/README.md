# chat-mobile

React Native / Expo chat reference app built on top of [cero](../../packages/cero).

## Architecture

```text
+---------------------------+        +----------------------------+
|  React Native JS thread   |        |   Bare worklet (BareKit)   |
|                           |        |                            |
|   @cero-base/cero/client.cero()      | <----> |  worklets/main.js          |
|   over BareKit.IPC        |  HRPC  |  serve() from chat-backend |
|   src/components/*        |        |  cero + chat-backend       |
+---------------------------+        +----------------------------+
```

- The Bare worklet owns the real cero instance: storage, hyperjoin, autobees.
- The JS thread connects via `cero(ipc)` from the generated client over `BareKit.IPC`.
  Every verb (`put`, `get`, `watch`, `open`, `invite`, `leave` and the rest) proxies through HRPC.

## Run

```sh
npm install              # from the monorepo root
cd example/chat-mobile

# start Metro / Expo:
npm run start

# launch on iOS or Android:
npm run ios
npm run android
```

The `expo-bare-kit` plugin (in `app.json`, with `metro.config.cjs`) packs the worker whenever Metro
starts and links its runtime at prebuild: run `npx expo prebuild` again when the worker gains a
native addon. `npm run ios` and `npm run android` first apply `patches/`, the one edit
`react-native-webrtc` needs for calls.

## Files

- `index.js` — Expo entry; registers the root component.
- `worklets/main.js` — the Bare worker: `start({ ipc })` boots `chat-backend` and
  attaches `serve()` to the stream. The example writes structured errors to `error.log` without messages or stacks.
- `src/lib/ipc.js` — starts the worker and sends the storage directory.
- `src/hooks/use-chat.js` — calls `cero.peek(ipc)` before connecting on the same stream.
- `src/components/call.js` — a call's tiles and buttons, over `react-native-webrtc`.
- `src/hooks/use-query.js` — `watch(ref)` as a React hook.
- `src/components/` — UI: router, setup, rooms list, room view, settings.

## Notes

- Uses cero's built-in HRPC via `@cero-base/cero/client` + `@cero-base/cero/server`.
- Plain `StyleSheet` (no tailwind) with a dark theme.
- The store holds your keys, so Android backup is off (`allowBackup: false` in `app.json`); the phrase is how you recover. On iOS the store sits in Documents, which device backups include.
