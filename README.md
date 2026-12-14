# Cero Base

Cero Base is a decentralized peer-to-peer (P2P) toolkit for building **unstoppable apps**.

Devices store their own data and exchange encrypted updates directly. Your app can
run without a central server. The [Cero SDK](packages/cero/README.md) runs on Node.js and Bare.

[Quick start](#quick-start) · [Options](#options) · [Cheat sheet](docs/cheatsheet.md) · [Printable PDF](output/pdf/cero-cheat-sheet.pdf) · [All guides](docs/README.md)

## Quick start

Create a room, save a message and read it back. Then connect two peers in code
or [chat in two terminals](#chat-in-two-terminals).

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

### 4. Connect two peers

Save **`peers.js`** next to `app.js`. Alice creates a room and invites Bob. Each
peer gets its own directory. In a real app, share the invite privately.

```js
// peers.js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const alice = await cero('./alice/data', spec)
const bob = await cero('./bob/data', spec)
try {
  const room = await cero.open(alice.room, { name: 'weekend' })
  const invite = await cero.invite(room, { ttl: '1h' })
  const joined = await cero.open(bob.room, { invite })
  await cero.put(room.messages, { text: 'See you on Saturday!' })

  for await (const { data } of cero.watch(joined.messages, { reverse: true, limit: 1 })) {
    if (!data.length) continue
    console.log(data[0].text)
    break
  }
} finally {
  await cero.close(bob)
  await cero.close(alice)
}
```

Run `node peers.js`. Bob prints **`See you on Saturday!`**. The watch sends the
current result first, then updates as messages arrive. `break` stops the watch.

## Options

Pass startup options as the third argument to `cero`. For example, give a new
device a name, choose a discovery channel and keep the last 100 log events in memory.

```js
const me = await cero('./demo/data', spec, {
  name: 'Laptop',
  channel: 'hello-chat',
  logs: 100
})
```

Use the same channel on both peers. Each directory remembers its first channel.

| Goal                                                          | Example                                                       |
| ------------------------------------------------------------- | ------------------------------------------------------------- |
| Invite a reader for a day                                     | `await cero.invite(room, { role: 'reader', ttl: '1d' })`      |
| [Review each join](docs/handles.md#confirm-joins)             | `await cero.invite(room, { confirm: true })`                  |
| Read the latest 20 messages                                   | `await cero.get(room.messages, { reverse: true, limit: 20 })` |
| [Discover nearby peers](docs/network.md#watch-nearby-devices) | `await cero.discover(me, true)` then `cero.watch(me.nearby)`  |

See [all startup options](docs/api.md#cerodir-spec-opts) or keep the [Cero cheat sheet](docs/cheatsheet.md) handy.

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
