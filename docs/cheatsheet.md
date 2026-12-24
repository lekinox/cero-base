# Cero 4.0 cheat sheet

[Printable PDF](../output/pdf/cero-cheat-sheet.pdf) · [Quick start](../README.md#quick-start) · [API reference](api.md)

## Start a chat

With Node.js 22+, run `npm install @cero-base/cero` in a new folder with `"type": "module"`
in its package.json. Save both files there. Run `node build.js`, then `node app.js`. You
should see `Hello, Cero!`.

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

`ref` points to this room's messages. To try a snippet, paste it before `cero.close(me)`. Keep `data/` private.

## Read and write

| Goal                     | JavaScript                                            |
| ------------------------ | ----------------------------------------------------- |
| Read a message           | `await cero.get(ref, msg.id)`                         |
| Pin a message            | `await cero.set(ref, { id: msg.id, pinned: true })`   |
| Add a message            | `await cero.put(ref, { text: 'Hi, Alice!' })`         |
| Delete a message         | `await cero.del(ref, msg.id)`                         |
| Attach an uploaded photo | `await cero.set(ref, { id: msg.id, photo: file.id })` |
| Keep a photo for offline | `await cero.download(room.files, msg.photo)`          |

`set` keeps omitted fields. With `{ upsert: false }` as a third argument, it skips missing rows.
`put` replaces all fields of an existing row. To [upload a photo](data.md#files), pass JPEG bytes as `data`.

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
- **A page** returns `{ data, size, limit, offset, total }`. Pass `total: true` to get a count.
- **A watch** sends the current result, then updates. Stop with `break` in a loop or `stream.destroy()` on a stream.

## Share a room

| Goal                 | JavaScript                               |
| -------------------- | ---------------------------------------- |
| List my rooms        | `await cero.get(me.room)`                |
| Reopen a room        | `await cero.open(me.room, { id })`       |
| List members         | `await cero.get(room.members)`           |
| Create an invite     | `const invite = await cero.invite(room)` |
| Join with an invite  | `await cero.open(me.room, { invite })`   |
| Close on this device | `await cero.close(room)`                 |
| Leave for good       | `await cero.leave(room)`                 |

## Review join requests

Make an invite that needs approval. Joins wait in `room.requests`.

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

Turn on Bluetooth discovery on both devices. Key the list by `device`, since one person can have several.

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
| Check a directory first     | `await cero.peek(dir, spec)`                          |
| Invite your own device      | `const invite = await cero.invite(me)`                |
| Prioritize an open room     | `await cero.activate(room)`                           |
| Pause and resume the app    | `await cero.suspend(me)` then `await cero.resume(me)` |
| Show the recovery phrase    | `await cero.reveal(me)`                               |
| Replace the local identity  | `const next = await cero.switch(me, { phrase })`      |
| Remove and wipe this device | `await cero.erase(me.device)`                         |

Only [link a device](identity.md#link-a-device) you control. Switching and erasing delete local data, so confirm first.
Never log a recovery phrase.

## Make a call

Turn on the [calls extension](calls.md#add-it) and get a microphone `stream` in the UI. Incoming calls appear in `me.local.rings`.

| Goal                         | JavaScript                                                  |
| ---------------------------- | ----------------------------------------------------------- |
| Start or join a call         | `const line = await cero.calls.dial(room, { stream })`      |
| List ongoing calls           | `await cero.get(room.calls, { endedAt: 0 })`                |
| Follow connected devices     | `cero.watch(line.peers, { status: cero.STATUS.CONNECTED })` |
| Mute or unmute               | `await cero.calls.mute(line.audio, muted)`                  |
| Share a screen, `null` stops | `await cero.calls.share(line.screen, screen)`               |
| Decline an incoming ring     | `await cero.calls.decline(room, ring)`                      |
| Leave on this device         | `await cero.calls.leave(line)`                              |
| End for everyone             | `await cero.calls.end(line)`                                |

## Worker and app logic

`tx`, `hook`, `derive` and `receive` run in the worker or a one-process app. In `save(batch)`, write to `batch.messages`.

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
