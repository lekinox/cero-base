# Apps

[Docs](README.md) · Previous: [Network](network.md) · Next: [Operators](operators.md)

The worker owns storage and sync. The UI calls Cero over a two-way stream called `ipc`.
Build the [quickstart schema](quickstart.md) once. Import `serve` in the worker and `cero`
in the UI. Both generated files already know your schema.

[Try both ends in Node](#try-it-in-one-file) · [Electron](#wire-it-into-electron) · [Expo](#wire-it-into-expo) · [Run the examples](#run-the-examples)

```js
// Worker
import { serve } from './spec/worker.js'

const server = await serve(ipc, { storage: './data' })
```

```js
// UI
import { cero } from './spec/client.js'

const held = await cero.peek(ipc)
const me = await cero(ipc)
const room = await cero.open(me.room, { name: 'general' })
await cero.put(room.messages, { text: 'from the UI' })
```

`peek` is optional. It returns `null` for a new store, `cero.SETUP.READY` for an existing identity,
or `cero.SETUP.RECOVERING` or `cero.SETUP.LINKING` during an unfinished setup. A setup screen can wait for
the user to choose how to continue before calling `cero(ipc)`. Reuse the same pipe.

## Why two processes

The worker owns storage, native modules, extensions and registered [operators](operators.md).
The generated client knows the ref and operator names. The UI can call a function
such as `operators.upload(me, file)` without bundling its implementation or the database.

## Try it in one file

Run `npm install streamx` in the quickstart project. Save this as `worker-demo.js`
and run `node worker-demo.js`. The two streams stand in for an IPC connection. You should
see one message with the text `from the UI`.

```js
import { Duplex } from 'streamx'
import { serve } from './spec/worker.js'
import { cero } from './spec/client.js'

const worker = new Duplex({
  write(data, cb) {
    ui.push(data)
    cb()
  }
})
const ui = new Duplex({
  write(data, cb) {
    worker.push(data)
    cb()
  }
})

const server = await serve(worker, { storage: './data' })
const me = await cero(ui)

const room = await cero.open(me.room, { name: 'general' })
await cero.put(room.messages, { text: 'from the UI' })
console.log((await cero.get(room.messages)).data)

await cero.close(me)
await server.close()
```

## Run the worker

```js
const server = await serve(ipc, {
  storage: './data', // required: the worker owns the directory
  bootstrap, // optional discovery nodes
  pairing: { timeout: 0 }, // keep recovery open until the user cancels
  logs: 100,
  onlog: (entry) => logger.write(entry)
})
```

Passing `bootstrap: undefined` uses the default network. Set `identity: { words: 24 }`
for a longer phrase on first launch or `handles: { idle: 0 }` to close unused rooms immediately.
See [startup options](api.md#cerodir-spec-opts) and [structured logs](errors.md#structured-logs).
Background errors reach the worker's `onerror` until a UI connects, then the UI's `onerror`.

`serve` inspects the store and starts opening an existing identity. Catch failures in the
worker and signal the UI through the worker exit. The app owns [boot recovery](errors.md#background-errors).

```js
// workers/main.js in example/chat-desktop, a Bare worker
/* global Bare */
import goodbye from 'graceful-goodbye'
import { serve } from 'chat-backend/server'

let server
try {
  server = await serve(Bare.IPC, { storage: Bare.argv[2] })
} catch {
  Bare.exit(1)
}

goodbye(() => server.close())
```

The UI closes the pipe on worker exit so pending calls reject. It can show a recovery
screen without copying worker output into the window.

## Connect the UI

```js
import { cero } from './spec/client.js'

const me = await cero(ipc, {
  onerror(err) {
    if (err.level === cero.LOGS.CRITICAL) showRecovery()
  }
})
const room = await cero.open(me.room, { name: 'team' })
cero.watch(room.messages).on('data', ({ data }) => render(data)) // render: your UI's
```

On a new store, the worker waits for the UI to connect. Pass `{ phrase }` to recover an
identity, `{ invite, onpairing }` to link a device, or neither to create a new identity.
Reconnecting keeps the identity already in the store. To replace it, use
[`cero.switch`](identity.md#switch-to-another-identity) explicitly.

The UI has the same app refs and builtins as the worker. Refs under `me.local` stay
on this device. The UI can use all app verbs except `hook`, `tx`,
`derive` and `receive`, which run where the store is open.

`cero(ipc, { push: firebase(messaging()) })` subscribes the device to pushes for its handles and acts on each push, with the platform's messaging service: see [Push notifications](network.md#push-notifications).

Each watch item is a full result, and with `changes: true` the client diffs them itself, so a slow link skips items, never changes. A reloaded UI is a new client on the same worker: its old streams end.

## Wire it into Electron

`example/chat-desktop` runs the worker above through four files:

- `electron/main.js` spawns `workers/main.js` with `pear-runtime`, passing its storage directory, and relays IPC and exit events to the window over `ipcMain` channels.
- `electron/preload.js` exposes that relay as `window.bridge`.
- `src/lib/ipc.js` wraps the bridge in a duplex and destroys it on worker exit.
- `src/hooks/use-chat.js` calls `cero.peek(ipc)` and then `cero(ipc, opts)` on the same stream.

```js
// src/lib/ipc.js, trimmed
import { Duplex } from 'streamx'

export function getIPC(path) {
  const stream = new Duplex({
    open(cb) {
      window.bridge.startWorker(path).then(() => cb(null), cb)
    },
    write(data, cb) {
      window.bridge.writeWorkerIPC(path, data).then(() => cb(null), cb)
    }
  })
  const off = window.bridge.onWorkerIPC(path, (data) => stream.push(data))
  const stop = window.bridge.onWorkerExit(path, () => stream.destroy())
  stream.once('close', () => {
    off()
    stop()
  })
  return stream
}
```

## Wire it into Expo

`example/chat-mobile` has one hop less: a Bare worker's IPC is a duplex on the JS thread. The
[`expo-bare-kit`](https://github.com/holepunchto/expo-bare-kit) plugin packs the worker and links
its runtime into the native app:

```json
{ "expo": { "plugins": [["expo-bare-kit", { "workers": ["worklets/main.js"] }]] } }
```

```js
// metro.config.cjs
const withBareKit = require('expo-bare-kit/metro')
module.exports = withBareKit(config)
```

```js
import { cero } from 'chat-backend/client'
import { getIPC } from '../lib/ipc'

const ipc = await getIPC()
const held = await cero.peek(ipc)
const me = await cero(ipc)
```

The worker, `worklets/main.js`, exports `start({ ipc }, ready)` and closes its server on shutdown.
The app's first message names `storage`, a folder in its documents. Metro packs the worker as it
starts and again when one of its modules changes; run `npx expo prebuild` again when the worker
gains a native addon. The app depends on `bare-stow-runtime`, which the packed worker imports.

## Pause in the background

The app's lifecycle belongs to the UI, so the UI tells the worker.

```js
import { AppState } from 'react-native'
// me comes from the UI's cero(ipc)

AppState.addEventListener('change', (state) => {
  if (state === 'background') cero.suspend(me)
  if (state === 'active') cero.resume(me)
})

// in an Electron window
document.addEventListener('visibilitychange', () => {
  if (document.hidden) cero.suspend(me)
  else cero.resume(me)
})
```

[Network](network.md) covers what pauses.

## What runs in the worker

- Run `hook`, `tx`, `derive` and `receive` in the worker. Register hooks in an extension's `setup`.
- Use `cero.peek(ipc)` in the UI to check setup before connecting. You can show progress while a recovery or device link finishes.
- Catch rejected calls in the UI and match on `err.code`. A refused write has `REFUSED` and can include `err.rule`. A denied join can include `err.reason`. See [Errors and logs](errors.md) before displaying details or saving a stack trace.

## Ship one spec to both sides

Ship the generated client and worker from the same build. A mismatched spec signature
rejects startup with `INVALID`. Rebuild once and update both bundles together.

Keep the generated `spec/` in version control for an app with existing users. Each build reads
the previous one to keep field positions and version history. The chat examples regenerate
theirs because they have no shipped stores to support.

When the app chooses a spec at runtime, use the lower-level entry points directly.

```js
// Worker
import { serve } from '@cero-base/cero/server'
const server = await serve(ipc, spec, { storage })
```

```js
// UI
import { cero } from '@cero-base/cero/client'
const held = await cero.peek(ipc, spec)
const me = await cero(ipc, spec, options)
```

## Run the examples

Run these commands from the repository root. The [shared backend](../example/chat-backend/README.md)
generates the same schema, client and worker for all three apps.

```sh
npm install
npm run build -w chat-backend
```

- [Terminal](../example/chat-terminal/README.md) — Run `node example/chat-terminal/index.js --name alice` and copy the room invite for Bob.
- [Electron](../example/chat-desktop/README.md) — Run `npm run dev:desktop -- --no-updates` to start Vite, Electron and the local worker.
- [Expo on iOS](../example/chat-mobile/README.md) — Run `npm run ios -w chat-mobile` to build and launch on the simulator.
- [Expo on Android](../example/chat-mobile/README.md) — Run `npm run android -w chat-mobile` for an emulator or attached device.

For mobile, install the native tools for your platform and start the simulator or emulator
first. Use `npm run ios -w chat-mobile -- --device` to choose an attached iPhone.
The first launch builds native dependencies. The [mobile guide](../example/chat-mobile/README.md)
covers rebuilding and testing the worker.

## Next

- [Operators](operators.md) for running a whole workflow in one worker request.
- [Extensions](extensions.md) to put hooks in a `setup` that runs in the worker.
- [Network](network.md) for mirrors, Bluetooth and what backgrounding pauses.
- [How it works](how-it-works.md) for what happens between the two devices.
