# Cero Base

Cero Base is a decentralized peer-to-peer (P2P) toolkit for building **unstoppable apps**.

Devices store their own data and exchange encrypted updates directly, without a central app
server. The [Cero SDK](packages/cero/README.md) runs on Node.js and [Bare](https://github.com/holepunchto/bare).

[Quick start](#quick-start) · [Cheat sheet](docs/cheatsheet.md) · [Printable PDF](output/pdf/cero-cheat-sheet.pdf) · [All guides](docs/README.md)

## Quick start

Build a small chat with one schema. After setup, each example runs on its own.

| Try it                                      | What you'll see                                       |
| ------------------------------------------- | ----------------------------------------------------- |
| [Create, read, update and delete](#crud)    | Pin a message, check its text and delete it.          |
| [Invite another person](#invite-a-peer)     | Bob sees Alice's message arrive through a live watch. |
| [Pair your own devices](#pair-your-devices) | A laptop and a phone share one identity.              |
| [Configure Cero](#options)                  | Set a channel, limit an invite or filter messages.    |

Prefer to try the app first? [Chat in two terminals](#chat-in-two-terminals).

### 1. Install Cero

You need Git, Node.js 22 or newer, npm and a network connection. If you already have a
checkout, start at `npm install`.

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

Save this as **`build.js`**. A **room** is a space you share, with its own members and
encryption key. Each message has text and a pinned flag.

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

Save **`app.js`** beside `build.js`. Here `me` is your identity, `room` is the space you
share, and `messages` is a **ref** that points to the messages inside it.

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

`put` adds a row, or replaces all its fields when the ID exists. `set` keeps the fields
you omit. Each run creates a new room. To reuse one, [reopen it by ID](docs/handles.md#open-a-handle).

## Invite a peer

Save **`peers.js`** next to `app.js`. It runs Alice and Bob in one process, each with their
own identity. Alice's invite lets Bob into this room only, so share it privately.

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

Run `node peers.js`. Bob prints **`See you on Saturday!`**. The watch sends the current
result first, which can be empty, then a new result as messages arrive. `break` stops it.

## Pair your devices

Use `cero.invite(laptop)` to link **your own device**. A linked device shares your identity
and private data, so never share this invite.

Save **`pair.js`** in the same folder. Both devices run on one computer. `onpairing` gives the
phone a request ID, and the laptop approves the request with that ID.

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

Run `node pair.js`. Both checks print `true`. Delete `phone/` before running it again,
because a folder that already holds an identity cannot link.
On real devices, [compare the request ID on both screens](docs/identity.md#link-a-device)
before approving. After pairing, reopen the phone with `await cero('./phone/data', spec)`.

## Options

Pass startup options as the third argument to `cero`. This one names a new device, sets a
channel and keeps the last 100 log events in memory.

```js
const me = await cero('./demo/data', spec, {
  name: 'Laptop',
  channel: 'hello-chat',
  logs: 100
})
```

Only peers on the same channel connect. A directory keeps its first channel. Reopening it
with another throws `CHANNEL_MISMATCH`.

| Goal                                                          | Example                                                       |
| ------------------------------------------------------------- | ------------------------------------------------------------- |
| Invite a reader for a day                                     | `await cero.invite(room, { role: 'reader', ttl: '1d' })`      |
| [Review each join](docs/handles.md#confirm-joins)             | `await cero.invite(room, { confirm: true })`                  |
| Read the latest 20 messages                                   | `await cero.get(room.messages, { reverse: true, limit: 20 })` |
| [Discover nearby peers](docs/network.md#watch-nearby-devices) | `await cero.discover(me, true)` then `cero.watch(me.nearby)`  |

See [all startup options](docs/api.md#cerodir-spec-opts) or keep the [Cero cheat sheet](docs/cheatsheet.md) handy.

## Chat in two terminals

Run the [terminal app](example/chat-terminal/README.md) twice from the repository root, once
for Alice and once for Bob.

**Alice** creates a room. Keep this terminal open.

```sh
npm run build -w chat-backend
node example/chat-terminal/index.js --name alice
```

**Bob** joins with the code Alice sees after `# invite`. Replace `PASTE_INVITE_HERE` with it.

```sh
node example/chat-terminal/index.js --name bob --join PASTE_INVITE_HERE
```

Type a message in either terminal and press Enter. It appears in both. Type `/quit` to exit.
Each terminal also prints a recovery phrase. Keep it private.

## Next steps

- [Build the interactive chat](docs/quickstart.md) with invites and live updates.
- [Edit a message or attach a photo](docs/data.md) with the data API.
- [Run the desktop or mobile app](docs/apps.md#run-the-examples) with Electron or Expo.

## Development

From the repository root, run `npm test` for Bare, `npm run test:node` for Node.js
or `npm run lint` to check the code and docs.

[API reference](docs/api.md) · [Troubleshooting](docs/errors.md) · [Developer tools](packages/tools/README.md) · [Changelog](CHANGELOG.md)

## License

Apache-2.0
