# Apps

[Docs](README.md) · Previous: [Network](network.md) · Next: [Operators](operators.md)

Run Cero in a worker that owns the storage and the network, and drive it from an Electron or Expo UI with the same verbs.

`build` generates two entry points. Use one at each end of a duplex stream.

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
await cero.put(me.notes, { title: 'from the UI' })
```

`peek` is optional. It returns `null` for a new store, `cero.SETUP.READY` for an existing identity,
or `cero.SETUP.RECOVERING` or `cero.SETUP.LINKING` during an unfinished setup. A setup screen can wait for
the user to choose how to continue before calling `cero(ipc)`. Reuse the same pipe.

## Why two processes

The worker owns storage, native modules and extensions. The generated client imports only the
UI API, RPC bindings and the ref names and kinds. Vite and Metro can bundle it without loading
the app's extension module or database code.

## Try it in one file

Any duplex works, so two streams that push into each other put both halves in one Node file.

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

await cero.put(me.notes, { title: 'from the UI' })
console.log((await cero.get(me.notes)).data)

await cero.close(me)
await server.close()
```

## Run the worker

```js
const server = await serve(ipc, {
  storage: './data', // required: the worker owns the directory
  name: 'laptop', // this device's name
  logs: 100,
  onlog: (entry) => logger.write(entry)
})
```

See [Structured logs](errors.md#structured-logs) for the fields in `onlog`. Other worker options include `channel`, `mirrors`, `bluetooth`, `storageKey`, `extensions`. Background errors reach `onerror` while no UI is connected, and the UI's `onerror` once one is.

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
cero.watch(room.notes).on('data', ({ data }) => render(data)) // render: your UI's
```

On a new store, the worker waits for the UI to connect. Pass `{ phrase }` to recover an
identity, `{ invite, onpairing }` to link a device, or neither to create a new identity.
Reconnecting keeps the identity already in the store. To replace it, use
[`cero.switch`](identity.md#switch-to-another-identity) explicitly.

The UI has the same app refs and builtins as the worker. Refs under `me.local` stay
on this device. The UI can use all app verbs except `hook`, `transact`,
`derive` and `receive`, which run where the store is open.

`cero(ipc, { push: firebase(messaging()) })` subscribes the device to pushes for its handles and acts on each push, with the platform's messaging service: see [Push while the app is dead](network.md#push-while-the-app-is-dead).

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
// me from the UI's cero(ipc, spec)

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

- `hook`, `receive` and `transact` take functions, so they run in the worker and the client has none. Register hooks in an extension's `setup`, which runs there.
- `cero.peek(ipc)` asks the worker what its store holds. A pending recovery or link can show a waiting screen while the worker continues.
- Errors cross as `code` and `message`, and a denied join with its `reason`, so match `err.code`. A hook that refuses a UI's write arrives as `REFUSED`.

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

Four npm workspaces under `example/` share one chat schema. Run `npm install` at the repository root, then `npm run build -w chat-backend` builds the spec; the dev scripts below run it for you.

**chat-backend** supplies the shared schema, build and generated entry points. The UI calls `cero(ipc)` directly and sets a profile name only on fresh setup. `npm test -w chat-backend` runs its tests.

**chat-terminal** opens Cero in process, no worker, in one file. The first run prints an invite and your phrase.

```sh
cd example/chat-terminal
node index.js --name alice                        # prints an invite
node index.js --join <invite> --name bob          # in a second terminal
node index.js --phrase --storage ./me            # another machine, the first still running; type the phrase
```

Without `--storage` every run is a fresh identity in a temporary directory. `/invite` prints a fresh invite, `/quit` exits.

**chat-desktop** is Electron with the worker above.

```sh
npm run dev:desktop -- --no-updates           # from the root: builds the spec, starts Vite and Electron
npm run dev -w chat-desktop -- --no-updates   # the same, once the spec is built
```

`--no-updates` keeps the example's over-the-air updates off, so Electron runs the worker on disk.

**chat-mobile** is Expo with the worker above, on iOS.

```sh
npm run dev:mobile                           # from the root: builds the spec and the simulator bundle, runs it
npm run build:device -w chat-mobile          # an iPhone bundle instead
npm run ios -w chat-mobile -- --device       # then run it on the iPhone
```

There is no Android bundle script, so the example runs on iOS only.

## Next

- [Operators](operators.md) for your business logic, one file per feature, called from either side.
- [Extensions](extensions.md) to put hooks in a `setup` that runs in the worker.
- [Network](network.md) for mirrors, Bluetooth and what backgrounding pauses.
- [How it works](how-it-works.md) for what happens between the two devices.
