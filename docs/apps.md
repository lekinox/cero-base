# Apps

[Docs](README.md) · Previous: [Network](network.md) · Next: [Operators](operators.md)

A desktop or mobile app runs Cero in two parts. Think of the **worker** as a small server inside
your app and the **UI** as its only client. The worker owns the data directory, syncs with other
devices and runs your [extensions](extensions.md) and [operators](operators.md). The UI draws the
screens and makes the same `cero.` calls you would make in one process. Each call travels to the
worker over a two-way stream called `ipc`. Your UI bundle never loads the database or native
modules, and a reloaded window reconnects to the same worker.

[Try both ends in Node](#try-it-in-one-file) · [Electron](#wire-it-into-electron) · [Expo](#wire-it-into-expo) · [Run the examples](#run-the-examples)

Build the [quickstart schema](quickstart.md) once. The build writes `spec/worker.js` for the
worker and `spec/client.js` for the UI.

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

`cero.peek(ipc)` is optional. It tells a setup screen what the store holds: `null` when it is new,
`cero.SETUP.READY` for an identity, or `cero.SETUP.RECOVERING` or `cero.SETUP.LINKING` while a
recovery or device link is unfinished. Then call `cero(ipc)` on the same stream.

## Try it in one file

Run `npm install streamx` in the quickstart project. Save this as `worker-demo.js` and run
`node worker-demo.js`. The two streams stand in for an IPC connection. You should see one message
with the text `from the UI`.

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

Start the worker with `serve`. Only `storage` is required.

```js
const server = await serve(ipc, {
  storage: './data', // required: the worker owns the directory
  bootstrap, // optional: nodes of a private test network
  pairing: { timeout: 0 }, // keep recovery open until the user cancels
  logs: 100,
  onlog: (entry) => logger.write(entry)
})
```

Without `bootstrap`, the worker uses the public network. Set `identity: { words: 24 }` for a longer
recovery phrase, or `handles: { idle: 0 }` to close unused rooms right away. See
[startup options](api.md#cerodir-spec-opts) and [structured logs](errors.md#structured-logs).
Background errors go to the worker's `onerror` until a UI connects, then to the UI's.

If the store holds an identity, `serve` starts opening it. When startup fails, exit the worker so
the UI can show a recovery screen. Your app owns [boot recovery](errors.md#background-errors).

```js
// workers/main.js in example/chat-desktop, a Bare worker, trimmed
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

When the worker exits, the UI closes the pipe so pending calls reject. It can show a recovery
screen without copying worker output into the window.

## Connect the UI

Connect the UI to the worker with `cero(ipc)`.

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

On a new store, the worker waits for this call. Pass nothing to create an identity, `{ phrase }`
to recover one, or `{ invite, onpairing }` to link this device to your others. Connecting again
keeps the identity in the store. To replace it, call [`cero.switch`](identity.md#switch-to-another-identity).

The UI has the same refs as the worker, including the refs under `me.local`, which stay on this
device. It can call every verb except `hook`, `tx`, `derive` and `receive`, which run where the
store is open.

For pushes, pass the platform's messaging service: `cero(ipc, { push: firebase(messaging()) })`.
The UI subscribes this device to pushes for its [handles](handles.md) and acts on each. See
[Push notifications](network.md#push-notifications).

Each `cero.watch` item is a full result. With `changes: true`, the UI works out the changes
itself, so a slow link skips items but never loses a change. A reloaded UI is a new client; its
old streams end.

A failed call rejects with an `err.code`. A refused write has `REFUSED` and can include
`err.rule`. A denied join can include `err.reason`. Read [Errors and logs](errors.md) before you
show details or save a stack trace.

## Wire it into Electron

The Electron main process starts the worker and relays bytes to the window. `example/chat-desktop`
does it in four files:

- `electron/main.js` spawns `workers/main.js` with `pear-runtime`, passing its storage directory, and relays IPC and exit events over `ipcMain` channels.
- `electron/preload.js` exposes that relay as `window.bridge`.
- `src/lib/ipc.js` wraps the bridge in a duplex and destroys it when the worker exits.
- `src/hooks/use-chat.js` calls `cero.peek(ipc)`, then `cero(ipc, opts)` on the same stream.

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

In `example/chat-mobile`, the worker runs inside the app and its IPC is a duplex on the JS thread.
The [`expo-bare-kit`](https://github.com/holepunchto/expo-bare-kit) plugin packs the worker and
links its runtime into the native app:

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

The worker, `worklets/main.js`, exports a default `start({ ipc }, ready)` that returns a cleanup
closing its server. The app's first message names `storage`, a folder in its documents. Metro
packs the worker when it starts and when one of its modules changes. Run `npx expo prebuild`
again when the worker gains a native addon. The app depends on `bare-stow-runtime`, which the
packed worker imports.

## Pause in the background

Tell the worker when the app goes to the background.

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

## Ship one spec to both sides

Ship the UI and the worker from the same build. If their spec signatures differ, startup rejects
with `INVALID`.

Once your app has users, commit the generated `spec/`. Each build reads the previous one to keep
field positions and version history. The chat examples regenerate theirs, since they have no
users yet.

When the app picks a spec at runtime, pass it to the lower-level entry points.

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

Run these from the repository root. The [shared backend](../example/chat-backend/README.md)
generates the same schema, client and worker for all three apps.

```sh
npm install
npm run build -w chat-backend
```

- [Terminal](../example/chat-terminal/README.md) — Run `node example/chat-terminal/index.js --name alice` and copy the room invite for Bob.
- [Electron](../example/chat-desktop/README.md) — Run `npm run dev:desktop -- --no-updates` to start Vite, Electron and the local worker.
- [Expo on iOS](../example/chat-mobile/README.md) — Run `npm run ios -w chat-mobile` to build and launch on the simulator.
- [Expo on Android](../example/chat-mobile/README.md) — Run `npm run android -w chat-mobile` for an emulator or attached device.

For mobile, install your platform's native tools and start the simulator or emulator first. Use
`npm run ios -w chat-mobile -- --device` to choose an attached iPhone. The first launch builds
native dependencies. The [mobile guide](../example/chat-mobile/README.md) covers rebuilding and
testing the worker.

## Next

- [Operators](operators.md) for running a whole workflow in one worker request.
- [Extensions](extensions.md) to put hooks in a `setup` that runs in the worker.
- [Network](network.md) for mirrors, Bluetooth and what backgrounding pauses.
- [How it works](how-it-works.md) for what happens between the two devices.
