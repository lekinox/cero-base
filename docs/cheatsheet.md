# Cero 4.0 cheat sheet

[Printable PDF](../output/pdf/cero-cheat-sheet.pdf) · [Quick start](../README.md#quick-start) · [API reference](api.md)

## Start a field notebook

With Node.js 22+, run `npm install` at the repository root. Save both files in a new subdirectory.
Run `node build.js`, then `node app.js`. Expect `Toucan at Pond`.

```js
// build.js
import { t } from '@cero-base/cero'
import { build } from '@cero-base/cero/build'

const sightings = t.collection({ bird: t.string, place: t.string, photo: t.file })
await build('./spec', { notebook: { sightings } })
```

```js
// app.js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const me = await cero('./data', spec)
try {
  const book = await cero.open(me.notebook, { name: 'River' })
  const ref = book.sightings
  const { data: row } = await cero.put(ref, { bird: 'Toucan', place: 'Bridge' })
  const { data } = await cero.set(ref, { id: row.id, place: 'Pond' })
  console.log(data.bird, 'at', data.place)
} finally {
  await cero.close(me)
}
```

`me` is your identity. `book` is an open shared space. `ref` selects a collection.
Try the snippets inside the `try` block. Keep `data/` private.

## Read and write

| Goal                     | Call                                                    |
| ------------------------ | ------------------------------------------------------- |
| Read one row             | `await cero.get(ref, row.id)`                           |
| Edit supplied fields     | `await cero.set(ref, { id: row.id, place: 'Pond' })`    |
| Add a row                | `await cero.put(ref, { bird: 'Heron', place: 'Lake' })` |
| Delete a row             | `await cero.del(ref, row.id)`                           |
| Attach an uploaded photo | `await cero.set(ref, { id: row.id, photo: file.id })`   |

**Keep other fields with `set`.** A `put` with an existing ID clears omitted optional fields.
Use `{ upsert: false }` as the third argument to `set` to edit only existing rows.
For a [photo](data.md#files), pass JPEG bytes as `data`.

```js
const { data: file } = await cero.put(book.files, { data: bytes, type: 'image/jpeg' })
```

## Filter and watch

```js
const query = { bird: 'Toucan', limit: 20, offset: 0, total: true }
const page = await cero.get(ref, query)
console.log(page.total, 'sightings')
for await (const { data } of cero.watch(ref, query)) {
  console.log(data.map((row) => row.place))
}
```

- **One row** returns `{ data }`. A missing row gives `data: null`.
- **A page** returns `{ data, size, limit, offset, total }`. `total` can be `null` unless requested.
- **A watch** sends the current result first. Use `break` to stop a loop or `stream.destroy()` for a stream.

## Share a notebook

| Goal                   | Call                                       |
| ---------------------- | ------------------------------------------ |
| List my notebooks      | `await cero.get(me.notebook)`              |
| Reopen one             | `await cero.open(me.notebook, { id })`     |
| List members           | `await cero.get(book.members)`             |
| Create a code          | `const invite = await cero.invite(book)`   |
| Join on another device | `await cero.open(me.notebook, { invite })` |
| Stop using it locally  | `await cero.close(book)`                   |
| Give up membership     | `await cero.leave(book)`                   |

## Review join requests

To review each join, create the invite with `confirm: true`. Choose one of the pending `requests`.

```js
const invite = await cero.invite(book, { confirm: true })
const { data: requests } = await cero.get(book.requests, { status: cero.STATUS.ASKING })
```

| Goal                   | Call                                            |
| ---------------------- | ----------------------------------------------- |
| Approve a request      | `await cero.accept(book, request)`              |
| Decline a request      | `await cero.decline(book, request, { reason })` |
| Withdraw my invite     | `await cero.revoke(book, invite)`               |
| Cancel my pending join | `await cero.cancel(me, invite)`                 |
| Rotate the shared key  | `await cero.rotate(book)`                       |

## Watch nearby devices

Enable Bluetooth discovery on both devices. Use `device` as the list key. One person can have several devices.

```js
await cero.discover(me, true)
const peers = cero.watch(me.nearby)
peers.on('error', (err) => console.error(err.code))
peers.on('data', ({ data }) => console.log(data.length, 'devices nearby'))
```

Stop listening with `peers.destroy()`. Turn discovery off separately with `await cero.discover(me, false)`.
Read the radio state from `(await cero.get(me.status)).data.nearby`.

## Manage a device

| Goal                        | Call                                                  |
| --------------------------- | ----------------------------------------------------- |
| Check setup before opening  | `await cero.peek(dir, spec)`                          |
| Invite your own device      | `const invite = await cero.invite(me)`                |
| Prioritize an open notebook | `await cero.activate(book)`                           |
| Pause and resume the app    | `await cero.suspend(me)` then `await cero.resume(me)` |
| Show the phrase privately   | `await cero.reveal(me)`                               |
| Replace the local identity  | `const next = await cero.switch(me, { phrase })`      |
| Remove and wipe this device | `await cero.erase(me.device)`                         |

**Protect local data.** Only [link a device](identity.md#link-a-device) you control. Switching identities replaces the local store.
Confirm before switching or erasing. Never log a recovery phrase.

## Make a call

Enable the [calls extension](calls.md#add-it) first. Get a microphone `stream` in the UI.
`dial` starts or joins a call. The `line` represents this device. Find incoming rings in `me.local.rings`.

| Goal                      | Call                                                        |
| ------------------------- | ----------------------------------------------------------- |
| Start or join             | `const line = await cero.calls.dial(book, { stream })`      |
| List ongoing calls        | `await cero.get(book.calls, { endedAt: 0 })`                |
| Follow connected devices  | `cero.watch(line.peers, { status: cero.STATUS.CONNECTED })` |
| Mute or unmute            | `await cero.calls.mute(line.audio, muted)`                  |
| Share or stop with `null` | `await cero.calls.share(line.screen, screen)`               |
| Decline an incoming ring  | `await cero.calls.decline(book, ring)`                      |
| Leave on this device      | `await cero.calls.leave(line)`                              |
| End for everyone          | `await cero.calls.end(line)`                                |

## Worker and app logic

Run callbacks in the worker or in process. In `save(batch)`, write to `batch.sightings`.

| Goal                         | Call                                                  |
| ---------------------------- | ----------------------------------------------------- |
| Commit writes together       | `await cero.tx(book, save)`                           |
| Register a rule during setup | `cero.hook(me.notebook.sightings, { before, after })` |
| Run a declared action        | `await cero.call(action, payload)`                    |
| Check a field is enabled     | `await cero.supports(ref, 'photo')`                   |
| Derive a mail address        | `const address = cero.derive(secret)`                 |
| Send to an address           | `await cero.send(me, address, value)`                 |
| Receive until `await stop()` | `const stop = cero.receive(me, secret, handler)`      |

[Files](data.md#files) · [Sharing](handles.md) · [Bluetooth](network.md#sync-nearby-over-bluetooth) · [Operators](operators.md) · [Errors and logs](errors.md)
