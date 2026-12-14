# Cero 4.0 cheat sheet

[Printable PDF](../output/pdf/cero-cheat-sheet.pdf) · [Quick start](../README.md#quick-start) · [API reference](api.md)

## Start a chat

With Node.js 22+, run `npm install` at the repository root. Save both files in a new folder.
Run `node build.js`, then `node app.js` in that folder. You should see `Hello, Cero!`.

```js
// build.js
import { t } from '@cero-base/cero'
import { build } from '@cero-base/cero/build'

const messages = t.collection({ text: t.string, pinned: t.bool, photo: t.file })
await build('./spec', { room: { messages } })
```

```js
// app.js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const me = await cero('./data', spec)
const room = await cero.open(me.room, { name: 'general' })
const ref = room.messages
const { data: msg } = await cero.put(ref, { text: 'Hello, Cero!' })
console.log(msg.text)
await cero.close(me)
```

Keep `data/` private. Try the snippets before `cero.close(me)`. Here, `ref` points to the messages in this room.

## Read and write

| Goal                     | JavaScript                                            |
| ------------------------ | ----------------------------------------------------- |
| Read a message           | `await cero.get(ref, msg.id)`                         |
| Pin a message            | `await cero.set(ref, { id: msg.id, pinned: true })`   |
| Add a message            | `await cero.put(ref, { text: 'Hi, Alice!' })`         |
| Delete a message         | `await cero.del(ref, msg.id)`                         |
| Attach an uploaded photo | `await cero.set(ref, { id: msg.id, photo: file.id })` |

`set` keeps omitted fields. Pass `{ upsert: false }` as the third argument to edit only existing rows.
`put` replaces the whole row for an existing ID. To [upload a photo](data.md#files), pass JPEG bytes as `data`.

```js
const { data: file } = await cero.put(room.files, { data: bytes, type: 'image/jpeg' })
```

## Filter and watch

```js
const query = { pinned: true, limit: 20, offset: 0, total: true }
const page = await cero.get(ref, query)
console.log(page.total, 'pinned messages')
for await (const { data } of cero.watch(ref, query)) {
  console.log(data.map((message) => message.text))
}
```

- **One row** returns `{ data }`. A missing row gives `data: null`.
- **A page** returns `{ data, size, limit, offset, total }`. Set `total: true` to request a count.
- **A watch** sends the current result first. Stop with `break` in a loop or `stream.destroy()` on a stream.

## Share a room

| Goal                     | JavaScript                               |
| ------------------------ | ---------------------------------------- |
| List my rooms            | `await cero.get(me.room)`                |
| Reopen a room            | `await cero.open(me.room, { id })`       |
| List members             | `await cero.get(room.members)`           |
| Create an invite         | `const invite = await cero.invite(room)` |
| Join from another device | `await cero.open(me.room, { invite })`   |
| Close this copy          | `await cero.close(room)`                 |
| Leave the room           | `await cero.leave(room)`                 |

## Review join requests

Create an invite that requires approval. Select a pending `request` from `requests`.

```js
const invite = await cero.invite(room, { confirm: true })
const { data: requests } = await cero.get(room.requests, { status: cero.STATUS.ASKING })
```

| Goal                   | JavaScript                                      |
| ---------------------- | ----------------------------------------------- |
| Approve a request      | `await cero.accept(room, request)`              |
| Decline a request      | `await cero.decline(room, request, { reason })` |
| Withdraw an invite     | `await cero.revoke(room, invite)`               |
| Cancel my pending join | `await cero.cancel(me, invite)`                 |
| Rotate the shared key  | `await cero.rotate(room)`                       |

## Watch nearby devices

Enable Bluetooth discovery on both devices. Use `device` as the list key. One person can have several devices.

```js
await cero.discover(me, true)
const peers = cero.watch(me.nearby)
peers.on('error', (err) => console.error(err.code))
peers.on('data', ({ data }) => console.log(data.length, 'devices nearby'))
```

Stop the watch with `peers.destroy()` and discovery with `await cero.discover(me, false)`.
Check the radio with `(await cero.get(me.status)).data.nearby`.

## Manage a device

| Goal                        | JavaScript                                            |
| --------------------------- | ----------------------------------------------------- |
| Check setup before opening  | `await cero.peek(dir, spec)`                          |
| Invite your own device      | `const invite = await cero.invite(me)`                |
| Prioritize an open room     | `await cero.activate(room)`                           |
| Pause and resume the app    | `await cero.suspend(me)` then `await cero.resume(me)` |
| Show the phrase privately   | `await cero.reveal(me)`                               |
| Replace the local identity  | `const next = await cero.switch(me, { phrase })`      |
| Remove and wipe this device | `await cero.erase(me.device)`                         |

Only [link a device](identity.md#link-a-device) you control. Switching identities replaces the local store.
Confirm before switching or erasing. Never log a recovery phrase.

## Make a call

Enable the [calls extension](calls.md#add-it) and get a microphone `stream` in the UI. Find incoming rings in `me.local.rings`.

| Goal                      | JavaScript                                                  |
| ------------------------- | ----------------------------------------------------------- |
| Start or join a call      | `const line = await cero.calls.dial(room, { stream })`      |
| List ongoing calls        | `await cero.get(room.calls, { endedAt: 0 })`                |
| Follow connected devices  | `cero.watch(line.peers, { status: cero.STATUS.CONNECTED })` |
| Mute or unmute            | `await cero.calls.mute(line.audio, muted)`                  |
| Share or stop with `null` | `await cero.calls.share(line.screen, screen)`               |
| Decline an incoming ring  | `await cero.calls.decline(room, ring)`                      |
| Leave on this device      | `await cero.calls.leave(line)`                              |
| End for everyone          | `await cero.calls.end(line)`                                |

## Worker and app logic

Run callbacks in the worker or in process. In `save(batch)`, write to `batch.messages`.

| Goal                         | JavaScript                                       |
| ---------------------------- | ------------------------------------------------ |
| Commit writes together       | `await cero.tx(room, save)`                      |
| Register a rule during setup | `cero.hook(me.room.messages, { before, after })` |
| Run a declared action        | `await cero.call(action, payload)`               |
| Check a field is enabled     | `await cero.supports(ref, 'photo')`              |
| Derive a mail address        | `const address = cero.derive(secret)`            |
| Send to an address           | `await cero.send(me, address, value)`            |
| Receive until `await stop()` | `const stop = cero.receive(me, secret, handler)` |

[Files](data.md#files) · [Sharing](handles.md) · [Bluetooth](network.md#sync-nearby-over-bluetooth) · [Operators](operators.md) · [Errors and logs](errors.md)
