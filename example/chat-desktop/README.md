# chat-desktop

The Electron UI talks to a Bare worker through the [shared chat backend](../chat-backend/README.md).
The worker owns storage and peer connections. Settings uses the
[upload operator](../chat-backend/operators.js) to update the avatar in one request.

## Run

From the repository root, run the following commands.

```sh
npm install
npm run dev:desktop -- --no-updates
```

The command builds the shared spec, starts Vite on `localhost:5173` and opens Electron.
`--no-updates` keeps the worker on the local build. Renderer changes reload automatically.
Restart Electron after changing worker code.

## Build a production bundle

```bash
npm run build --workspace chat-desktop   # bundles renderer to dist/
npm start --workspace chat-desktop       # builds + launches Electron
```

## Follow a request

1. `electron/main.js` starts `workers/main.js` and relays messages through the preload bridge.
2. The worker calls `serve` from `chat-backend/server` with `Bare.IPC` and its storage directory.
3. `src/lib/ipc.js` wraps the bridge in a two-way stream.
4. `src/hooks/use-chat.js` imports `cero` from `chat-backend/client`. It checks
   `cero.peek(ipc)` and then calls `cero(ipc, options)` on the same stream.

See [Connect an Electron UI](../../docs/apps.md#wire-it-into-electron) for a smaller example.
