# Cero Base

Cero Base is a decentralized peer-to-peer (P2P) toolkit for building **unstoppable apps**.

Devices store their own data and exchange encrypted updates directly, without a
central app server. The [Cero SDK](packages/cero/README.md) runs on Node.js and Bare.

[Quick start](#quick-start) · [Cheat sheet](docs/cheatsheet.md) · [Printable PDF](output/pdf/cero-cheat-sheet.pdf) · [All guides](docs/README.md)

## Quick start

Build a small chat with one schema. Run each example independently after setup.

| Try it                                      | What you'll see                                       |
| ------------------------------------------- | ----------------------------------------------------- |
| [Create, read, update and delete](#crud)    | Pin a message, check its text and delete it.          |
| [Invite another person](#invite-a-peer)     | Bob sees Alice's message arrive through a live watch. |
| [Pair your own devices](#pair-your-devices) | A laptop and a phone share one identity.              |
| [Configure Cero](#options)                  | Set a channel, limit an invite or filter messages.    |

Prefer to try the app first? [Chat in two terminals](#chat-in-two-terminals).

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

Save this as **`build.js`**. A room has its own members and encryption key.
Each message has text and a flag for pinning it.

```js
// build.js
import { t } from '@cero-base/cero'
import { build } from '@cero-base/cero/build'

const messages = t.collection({ text: t.string, pinned: t.bool })
await build('./spec', { room: { messages } })
```

```sh
node build.js
```

Keep the generated `spec/` folder. Run the build again when you change the [schema](docs/schema.md).

## CRUD

Save **`app.js`** beside `build.js`. Here `me` is your identity, `room` is the
space you share, and `messages` points to the collection inside it.

```js
// app.js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const me = await cero('./data', spec)
const room = await cero.open(me.room, { name: 'general' })
const messages = room.messages

// Create
const { data: message } = await cero.put(messages, { text: 'Hello, Cero!' })
const { id } = message

// Read
const { data } = await cero.get(messages, id)
console.log(data.text) // Hello, Cero!

// Update
const { data: edited } = await cero.set(messages, { id, pinned: true })
console.log(edited.text, edited.pinned) // Hello, Cero! true

// Delete
await cero.del(messages, id)
const { data: deleted } = await cero.get(messages, id)
console.log(deleted) // null

await cero.close(me)
```

```sh
node app.js
```

`put` creates a row or replaces the app fields for an existing ID. `set` keeps
fields you omit. `get` returns `data: null` after deletion.
Each run creates a new room. [Reopen a room by ID](docs/handles.md#open-a-handle) to reuse it.

## Invite a peer

Save **`peers.js`** next to `app.js`. Alice and Bob have separate identities.
A room invite gives Bob access to this room only. Share it privately.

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

## Pair your devices

Use `cero.invite(laptop)` to link **your own device**. A linked device shares
your identity and private data. Never send this invite to someone else.

Save **`pair.js`** in the same folder. This demo runs both devices on one computer.
The phone sends its request ID back to the laptop so it can approve that exact request.

```js
// pair.js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const laptop = await cero('./laptop/data', spec)
const invite = await cero.invite(laptop)

const pairing = Promise.withResolvers()
const linking = cero('./phone/data', spec, { invite, onpairing: pairing.resolve })
const id = await pairing.promise

for await (const { data: request } of cero.watch(laptop.requests, id)) {
  if (!request) continue
  await cero.accept(laptop, request)
  break
}

const phone = await linking
console.log(phone.id === laptop.id) // true
console.log(phone.device.id !== laptop.device.id) // true
await cero.close(phone)
await cero.close(laptop)
```

Run `node pair.js` with a fresh phone directory. Both checks print `true`.
On separate devices, [compare the request IDs on both screens](docs/identity.md#link-a-device)
before approving. After pairing, reopen the phone with `await cero('./phone/data', spec)`.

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
