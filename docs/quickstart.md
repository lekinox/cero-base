# Quickstart

[Docs](README.md) · Next: [Schema](schema.md)

Build a chat in three files. Alice creates a room, Bob joins it with an invite, and their
messages appear in both terminals. Both users can run on one machine. You need Node.js 22
or newer, npm and a network connection.

## 1. Set up the project

**Working in the source checkout?** Run these commands from the repository root.
The demo uses the local workspace packages.

```sh
npm install
mkdir chat
cd chat
```

**Using the published package?** Start in an empty directory instead.
Skip this block if you are using the checkout.

```sh
npm init -y
npm pkg set type=module
npm install @cero-base/cero@4
```

Create the three files below in this directory. Each user's data goes in `alice/` or `bob/`.
Keep both private and add them to `.gitignore`.

## 2. Describe the data

Create **`schema.js`**. It declares a **room**, a kind of **handle**: a shared space with its
own members and encryption key. A message needs only `text`. Cero records the sender in `createdBy`.

```js
// schema.js
import { t } from '@cero-base/cero'

export const schema = {
  room: { messages: t.collection({ text: t.string }) }
}
```

Create **`build.js`**. It turns your schema into a `spec/` folder that both users load.

```js
// build.js
import { build } from '@cero-base/cero/build'
import { schema } from './schema.js'

await build('./spec', schema)
```

Run it now, and again whenever you change the schema. Keep the `spec/` folder between builds.

```sh
node build.js
```

## 3. Write the chat

Create **`chat.js`**. It takes a user name and, to join a room, an invite. The name picks the
data directory, and each directory holds one identity and its rooms.

```js
// chat.js
import readline from 'readline'
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const [name, invite] = process.argv.slice(2)
if (!name) throw new Error('Run node chat.js alice or node chat.js bob INVITE')

const me = await cero(`./${name}`, spec)
const input = readline.createInterface({ input: process.stdin })

try {
  const { data: rooms } = await cero.get(me.room, { limit: 1 })
  let room
  if (invite) {
    room = await cero.open(me.room, { invite })
  } else if (rooms.length) {
    room = await cero.open(me.room, { id: rooms[0].id })
  } else {
    room = await cero.open(me.room, { name: 'general' })
    console.log('Room invite', await cero.invite(room))
  }

  const messages = cero.watch(room.messages, { changes: true })
  messages.on('data', ({ changes }) => {
    for (const { prev, next } of changes) {
      if (prev || !next?.text) continue
      const sender = next.createdBy === me.id ? 'you' : 'peer'
      const text = next.text.replace(/\p{Cc}/gu, '')
      console.log(`${sender}> ${text}`)
    }
  })
  messages.on('error', (err) => console.error('Watch failed', err.code))

  console.log('Ready. Type a message or /quit.')
  for await (const text of input) {
    if (text === '/quit') break
    if (text.trim()) await cero.put(room.messages, { text })
  }
  messages.destroy()
} finally {
  input.close()
  await cero.close(me)
}
```

`cero.get(me.room)` lists the rooms on this device. `cero.open` takes one selector: `{ name }`
creates a room, `{ invite }` joins one and `{ id }` reopens one. This demo reopens the first room it finds.

`room.messages` is a **ref**: it tells `put` where to write and `watch` what to follow.
With `changes: true`, each watch result lists changed rows as `{ prev, next }` pairs. Existing
rows in the first result and new messages later both have an empty `prev`, so the loop prints
those. It strips terminal control characters before printing; the stored text is unchanged.

## 4. Try it in two terminals

**Terminal A.** From the demo directory, start Alice and leave her running.

```sh
node chat.js alice
```

Copy the full string after `Room invite`. Type `Hello Bob` and press Enter.

**Terminal B.** Open the same directory in a second terminal. Replace `PASTE_INVITE_HERE`
with Alice's invite.

```sh
node chat.js bob PASTE_INVITE_HERE
```

Bob should see `peer> Hello Bob`, even though Alice sent it before he joined.
Type `Hi Alice` in Bob's terminal. Alice should see `peer> Hi Alice`.

## 5. Reopen the room

Type `/quit` in each terminal. Run `node chat.js alice` in one and `node chat.js bob`
in the other. Both should show the saved messages. Bob no longer needs the invite.

## If something goes wrong

| Symptom                          | What to do                                                                                |
| -------------------------------- | ----------------------------------------------------------------------------------------- |
| Cannot find `./spec/index.js`    | Run `node build.js` in the directory that has `chat.js`.                                  |
| The join fails with `TIMEOUT`    | Keep Alice running, check the invite and run Bob's command again.                         |
| Bob prints his own `Room invite` | He started without one. Run `node chat.js bob2 PASTE_INVITE_HERE`, then reopen as `bob2`. |
| The store is already open        | Give each terminal its own name. Only one process can open a directory.                   |

## Next

- [Schema](schema.md) shows how to add fields and indexes.
- [Sharing](handles.md) explains roles, expiring invites and approval.
- [Your devices](identity.md) shows how to link a second device to the **same** identity.
- The [terminal example](../example/chat-terminal/README.md) adds display names and commands for invites and device linking.
