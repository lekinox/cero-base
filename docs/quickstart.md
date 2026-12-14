# Quickstart

[Docs](README.md) · Next: [Schema](schema.md)

Build a chat in three files. Alice creates a room, Bob joins with an invite, and messages
appear in both terminals. You need Node.js 22 or newer, npm and a network connection.
You can run both users on one machine.

## 1. Set up the project

**Using the 4.0 source checkout?** Run these commands from the repository root.
The demo uses the local workspace packages.

```sh
npm install
mkdir chat
cd chat
```

**Using a published 4.x package?** Start in an empty directory instead. Skip this block if
you are using the checkout. The examples on this branch require the 4.x API.

```sh
npm init -y
npm pkg set type=module
npm install @cero-base/cero@4
```

Create the following three files in your demo directory. Keep the `alice/` and `bob/` data
directories private. Add them to your `.gitignore` before committing anything.

## 2. Describe the data

Create **`schema.js`**. A room is a **handle**, a shared space with its own members and
encryption key. Each message needs one field. Cero records the sender in `createdBy`.

```js
// schema.js
import { t } from '@cero-base/cero'

export const schema = {
  room: { messages: t.collection({ text: t.string }) }
}
```

Create **`build.js`**. The build turns your schema into the files that both users will load.

```js
// build.js
import { build } from '@cero-base/cero/build'
import { schema } from './schema.js'

await build('./spec', schema)
```

Run this once now and again whenever you change the schema. Keep the generated `spec/` directory
between builds of the same 4.x app.

```sh
node build.js
```

## 3. Write the chat

Create **`chat.js`**. The first argument selects the data directory. Each directory holds
one identity and its rooms. The second argument is an optional room invite.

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

`cero.open` takes one selector. Use `{ name }` to create a room, `{ invite }` to join one,
or `{ id }` to reopen it. This demo reopens the first room it finds.

`room.messages` is a **ref**. It tells `put` where to write and `watch` what to follow.
The first watch result includes existing rows. Later results include changes. The loop
prints only new rows, where `prev` is empty and `next` contains the message.
It strips terminal control characters from the displayed text and keeps the stored message intact.

## 4. Try it in two terminals

**Terminal A.** From the demo directory, start Alice and leave the process running.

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

| Symptom                           | What to check                                                                                 |
| --------------------------------- | --------------------------------------------------------------------------------------------- |
| Cannot find `./spec/index.js`     | Run `node build.js` in the directory containing `chat.js`.                                    |
| The join returns `TIMEOUT`        | Keep Alice online, check the invite and retry Bob's command in the same directory.            |
| Both terminals print a new invite | Quit Bob and try `node chat.js bob2 PASTE_INVITE_HERE` with Alice's invite. Reopen as `bob2`. |
| The store is already open         | Use a different name for each terminal. A directory belongs to one running process.           |

## Next

- [Schema](schema.md) shows how to add fields and indexes.
- [Sharing](handles.md) explains roles, expiring invites and approval.
- [Your devices](identity.md) shows how to link a second device to the **same** identity.
- The [terminal example](../example/chat-terminal/README.md) adds display names and commands for invites and device linking.
