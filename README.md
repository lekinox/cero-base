# Cero Base

Cero Base is a decentralized peer-to-peer (P2P) toolkit for building **unstoppable apps**.

Devices store their own data and exchange encrypted updates directly. Your app can
run without a central server. The [Cero SDK](packages/cero/README.md) runs on Node.js and Bare.

[Quick start](#quick-start) · [Chat in two terminals](#chat-in-two-terminals) · [All guides](docs/README.md)

## Quick start

Create a chat room, save a message and read it back. Then connect two peers to see
messages sync.

### 1. Install Cero

You'll need Git, Node.js 22 or newer and npm. This example uses the 4.x API from
the repository. If you already have a checkout, start at `npm install`.

```sh
git clone https://github.com/lekinox/cero-base.git
cd cero-base
npm install
mkdir hello-chat
cd hello-chat
printf 'data/\n' >> .gitignore
```

Keep `data/` private. It holds your identity and messages.

### 2. Define a message

Save this as **`build.js`**. Each room has a collection of messages. Each message
has one field, `text`.

```js
// build.js
import { t } from '@cero-base/cero'
import { build } from '@cero-base/cero/build'

const messages = t.collection({ text: t.string })
await build('./spec', { room: { messages } })
```

```sh
node build.js
```

Keep the generated `spec/` folder. Run the build again when you change the [schema](docs/schema.md).

### 3. Send your first message

Save this as **`app.js`** next to `build.js`.

```js
// app.js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const me = await cero('./data', spec)
const room = await cero.open(me.room, { name: 'general' })
await cero.put(room.messages, { text: 'Hello, Cero!' })

const { data } = await cero.get(room.messages)
console.log(data[0].text)
await cero.close(me)
```

```sh
node app.js
```

You should see **`Hello, Cero!`**. Each run creates a new room. To keep chatting
in the same room, [reopen it by ID](docs/handles.md#open-a-handle).

## Chat in two terminals

Run the [terminal app](example/chat-terminal/README.md) twice, once for Alice and once
for Bob. Each terminal runs a peer with its own identity. Start both at the repository root.

**Alice** creates a room. Keep this terminal open.

```sh
npm run build -w chat-backend
node example/chat-terminal/index.js --name alice
```

**Bob** joins with the code Alice sees after `# invite`. Replace `PASTE_INVITE_HERE`
with that code. Keep the recovery phrase private.

```sh
node example/chat-terminal/index.js --name bob --join PASTE_INVITE_HERE
```

Type a message in either terminal and press Enter. It should appear in both.
Type `/quit` to exit.

## Next steps

- [Build the interactive chat](docs/quickstart.md) with invites and live updates.
- [Edit a message or attach a photo](docs/data.md) with the data API.
- [Run the desktop or mobile app](docs/apps.md#run-the-examples) with Electron or Expo.
- [Upgrade from 3.x](docs/api.md#upgrading-from-311) before opening an existing store.

## Development

From the repository root, run `npm test` for Bare, `npm run test:node` for Node.js
or `npm run lint` to check the code and docs.

[API reference](docs/api.md) · [Troubleshooting](docs/errors.md) · [Developer tools](packages/tools/README.md) · [Changelog](CHANGELOG.md)

## License

Apache-2.0
