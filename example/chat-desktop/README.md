# chat-desktop

An Electron chat app on the [shared chat backend](../chat-backend/README.md). A Bare worker
process owns storage and peer connections, and the window shows the UI. Settings changes your
avatar in one request with the [upload operator](../chat-backend/operators.js).

## Run

You need Git, Node.js 22 or newer and npm.

```sh
git clone https://github.com/lekinox/cero-base.git
cd cero-base
npm install
npm run dev:desktop -- --no-updates
```

The last command builds the shared spec, starts Vite on `localhost:5173` and opens Electron. Enter
a name and choose **Continue**. `--no-updates` keeps the worker on your local code. UI changes
reload by themselves. Restart Electron after changing worker code.

To chat with yourself, keep that window open and start a second one with its own folder.

```sh
cd example/chat-desktop
npm run dev -- --no-updates --storage "$HOME/cero-chat-bob"
```

In the first window, name a room and choose **New**, then **Invite** and **Copy**. Paste the code
into **Invite code** in the second window and choose **Join**.

## Build a production bundle

```bash
npm run build --workspace chat-desktop               # bundles the UI into dist/
npm start --workspace chat-desktop -- --no-updates   # builds, then opens Electron
```

## Follow a request

1. `electron/main.js` starts `workers/main.js` and relays messages through the preload bridge.
2. The worker calls `serve` from `chat-backend/server` with `Bare.IPC` and its storage folder.
3. `src/lib/ipc.js` wraps the bridge in a two-way stream.
4. `src/hooks/use-chat.js` imports `cero` from `chat-backend/client`. It checks `cero.peek(ipc)`,
   then calls `cero(ipc, options)` on the same stream.

[Wire it into Electron](../../docs/apps.md#wire-it-into-electron) walks through a smaller version.
