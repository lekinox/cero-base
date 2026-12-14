# Cero Base

Build a local-first app with [Cero](packages/cero/README.md). Writes go to the device first.
Peers sync encrypted data directly, so a shared room works without a server.

> [!IMPORTANT]
> This branch documents **Cero 4.0**. Upgrading from 3.x? Back up your data and read the
> [migration guide](docs/api.md#upgrading-from-311) before opening a store.
> Use separate directories for the 4.x spec and data.

## Try it in two terminals

Use Node.js 22 or newer. Run these commands from the repository root.

```sh
npm install
npm run build -w chat-backend
node example/chat-terminal/index.js --name alice
```

Leave Alice running. Copy the **room invite** printed after `# invite`. Keep the recovery phrase private.
In a second terminal at the repository root, replace `PASTE_INVITE_HERE` with the full invite.

```sh
node example/chat-terminal/index.js --name bob --join PASTE_INVITE_HERE
```

Type a message in either terminal and press Enter. Both should show it. Use `/quit` to exit.
The [terminal guide](example/chat-terminal/README.md) explains how to keep your data between runs.

## Build your own app

The [quickstart](docs/quickstart.md) builds the same chat from a schema, a build script and
a small Node.js app. Once you have the generated `spec`, these are the main steps.

```js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const me = await cero('./data', spec)
const room = await cero.open(me.room, { name: 'general' })
await cero.put(room.messages, { text: 'Hello' })

const { data } = await cero.get(room.messages)
console.log(data[0].text) // Hello
await cero.close(me)
```

`me` holds your private data. A room is a **handle**, a space with its own members and
encryption key. `room.messages` is a **ref** that tells Cero which collection to read or write.

| I want to…                            | Start here                                                                                                       |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Define a collection or attach files   | [Schema](docs/schema.md) and [Data](docs/data.md)                                                                |
| Invite a person or link my own device | [Sharing](docs/handles.md) and [Your devices](docs/identity.md)                                                  |
| Build a desktop or mobile UI          | [Worker and UI](docs/apps.md), [Electron](example/chat-desktop/README.md), [Expo](example/chat-mobile/README.md) |
| See who is connected to a call        | [Calls](docs/calls.md#follow-a-call)                                                                             |
| Look up an option, status or error    | [API](docs/api.md), [Errors](docs/errors.md) and [Changelog](CHANGELOG.md)                                       |

The [docs index](docs/README.md) links to every guide.

## Optional services

| Service                             | When to use it                                                                                                                                                       |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Mirror](services/mirror/README.md) | Members need to sync even when they are online at different times.                                                                                                   |
| [Relay](services/relay/README.md)   | Two devices cannot connect directly.                                                                                                                                 |
| [Pulse](services/pulse/README.md)   | The app is running and should sync rooms it has closed.                                                                                                              |
| [Push](services/push/README.md)     | Firebase should notify a phone while the app is closed. Run the gateway separately or with the [mirror's push profile](services/mirror/README.md#run-both-together). |

## Packages and development

- [Cero](packages/cero/README.md) is the SDK for apps. It runs on Node.js and Bare.
- [Core](packages/core/README.md) provides the underlying [primitives](docs/core.md).
- [Tools](packages/tools/README.md) lets you inspect a running app during development.

Run the [verbs example](packages/cero/example/verbs.js) on a private test network to exercise
all 29 app verbs and six call controls. It simulates WebRTC and Bluetooth.

```sh
node packages/cero/example/verbs.js
npm test
npm run test:node
npm run lint
```

Cero uses the [Pear](https://pears.com) stack by [Holepunch](https://holepunch.to). See
[How it works](docs/how-it-works.md) for replication, key rotation and conflict handling.

## License

Apache-2.0
