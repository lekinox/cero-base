# Cero Base

Cero Base is a JavaScript toolkit for building apps that work offline. Use it for a
field notebook, a team checklist or a shared photo album. Each device saves changes
locally and shares encrypted updates over the internet or nearby over Bluetooth.

[Quick start](#quick-start) · [Read and edit data](#read-and-edit-data) · [Add features](#add-features) · [All guides](docs/README.md)

## Quick start

Use Node.js 22 or newer. From the root of this **4.0 source checkout**, run the
[demo](packages/cero/example/verbs.js) to see two devices exchange data on a private
test network. It uses temporary storage and simulates Bluetooth and WebRTC.

```sh
npm install
node packages/cero/example/verbs.js
```

Look for `# ok` at the end. Next, build a field notebook that you can
[edit offline](#save-and-reopen-a-sighting) and [share with a reader](#share-the-notebook).
For an interactive example, try the [two-terminal chat](example/chat-terminal/README.md).

Upgrading from 3.x? Back up your data and use separate directories for the 4.x spec and
store. Read the [migration guide](docs/api.md#upgrading-from-311) before opening existing data.

### Describe the data

From the repository root, create a directory for the notebook. Keep Ana's and Leo's
private data out of Git.

```sh
mkdir field-notes
cd field-notes
printf 'ana/\nleo/\n' >> .gitignore
```

Create **`build.js`**. Each notebook holds a collection of bird sightings. The build
turns this schema into a **spec** that both devices use.

```js
// build.js
import { t } from '@cero-base/cero'
import { build } from '@cero-base/cero/build'

const sightings = t.collection({ bird: t.string, place: t.string })
await build('./spec', { notebook: { sightings } })
```

```sh
node build.js
```

Keep `spec/` and rerun the build whenever you change the schema.

### Save and reopen a sighting

Create **`app.js`**. Ana's first run creates a notebook and saves a toucan sighting.
Later runs reopen the notebook by ID. Pass a place on the command line to correct
the sighting. The empty `bootstrap` list keeps this example off the public network.

```js
// app.js
import process from 'process'
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const me = await cero('./ana', spec, { bootstrap: [] })
try {
  const { data: books } = await cero.get(me.notebook, { limit: 1 })
  let book
  if (books.length) {
    book = await cero.open(me.notebook, { id: books[0].id })
  } else {
    book = await cero.open(me.notebook, { name: 'River trail' })
    await cero.put(book.sightings, { id: 'first', bird: 'Toucan', place: 'Bridge' })
  }

  const ref = book.sightings
  const place = process.argv[2]
  if (place) await cero.set(ref, { id: 'first', place })

  const { data } = await cero.get(ref, 'first')
  console.log(data.bird, 'at', data.place)
} finally {
  await cero.close(me)
}
```

Run the app three times to save, edit and read back the sighting.

```sh
node app.js
node app.js Pond
node app.js
```

```text
Toucan at Bridge
Toucan at Pond
Toucan at Pond
```

The last run reads the edit from `ana/`. `cero.set` keeps the bird's name when you
change the place. Calling `cero.put` with the same ID replaces all the app fields.

## Read and edit data

The notebook is a **handle**, a space with its own members and encryption key.
The **ref** `book.sightings` selects a collection in that space. The same
[data methods](docs/data.md) work on any collection.

To try either example, paste it into `app.js` after `console.log`, before `finally`.
Run `node app.js` again.

### Save two sightings and filter a page

Write through `batch.sightings` so both rows [commit together](docs/data.md#batch-writes).
The IDs let you rerun the example without adding duplicates.

```js
await cero.tx(book, async (batch) => {
  await cero.put(batch.sightings, { id: 'dawn', bird: 'Heron', place: 'Lake' })
  await cero.put(batch.sightings, { id: 'dusk', bird: 'Heron', place: 'Marsh' })
})

const page = await cero.get(ref, { bird: 'Heron', limit: 1, total: true })
console.log(page.size, 'of', page.total, 'herons') // 1 of 2 herons
console.log(page.data[0].place) // Lake
```

Add `offset: 1` to [the query](docs/data.md#filter-search-and-page) to see the second
match, `Marsh`. The total stays at two.

### Delete one sighting

Omit `id` to let Cero generate one. Use the returned ID to delete just that row.

```js
const { data: draft } = await cero.put(ref, { bird: 'Egret', place: 'Creek' })
await cero.del(ref, draft.id)
const { data: missing } = await cero.get(ref, draft.id)
console.log(missing) // null
```

## Share the notebook

After [saving a sighting](#save-and-reopen-a-sighting), create **`share.js`** in
`field-notes/`. This runs Ana and Leo on one computer using a private test network.
Ana invites Leo as a reader the first time. Later, Leo reopens his copy by ID.

```js
// share.js
import createTestnet from '@hyperswarm/testnet'
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const net = await createTestnet(3)
const options = { bootstrap: net.bootstrap }
const ana = await cero('./ana', spec, options)
const leo = await cero('./leo', spec, options)

try {
  const { data: books } = await cero.get(ana.notebook, { limit: 1 })
  if (!books.length) throw new Error('Run node app.js first')
  const book = await cero.open(ana.notebook, { id: books[0].id })
  const { data: sighting } = await cero.get(book.sightings, 'first')

  const { data: saved } = await cero.get(leo.notebook, book.id)
  let joined
  if (saved) {
    joined = await cero.open(leo.notebook, { id: book.id })
  } else {
    const invite = await cero.invite(book, { role: 'reader' })
    joined = await cero.open(leo.notebook, { invite })
  }

  for await (const { data } of cero.watch(joined.sightings, sighting.id)) {
    if (data?.place !== sighting.place) continue
    console.log('Leo sees', data.bird, 'at', data.place)
    break
  }
} finally {
  await cero.close(leo)
  await cero.close(ana)
  await net.destroy()
}
```

Use the original `app.js` to change the place while Leo is offline. Run `share.js`
after each edit to see what reaches his device.

```sh
node app.js Pond
node share.js
node app.js Lake
node share.js
```

```text
Toucan at Pond
Leo sees Toucan at Pond
Toucan at Lake
Leo sees Toucan at Lake
```

[`cero.watch`](docs/data.md#follow-changes) sends Leo's current result first, then updates.
The loop waits for Ana's latest place and stops watching with `break`.

In a real app, each device opens its own identity with `cero(dir, spec)`. Send the
[invite](docs/handles.md#invite-someone) privately. For a complete app that exchanges
invites and messages, [build a chat](docs/quickstart.md).

## Add features

### Work nearby without internet

On supported devices, turn on Bluetooth discovery in both apps. Use `me.nearby` to list
connected devices. A person still needs an invite to join the notebook.

```js
await cero.discover(me, true)
const { data: devices } = await cero.get(me.nearby)
```

[Watch nearby devices](docs/network.md#sync-nearby-over-bluetooth) as they come and go.
The same notebook, invites and data verbs work over Bluetooth.

### Build a desktop or mobile app

A **worker** runs storage and networking in the background. Your UI uses the same Cero
verbs as the Node.js example. Follow the [worker guide](docs/apps.md) or try the
[Electron](example/chat-desktop/README.md) and [Expo](example/chat-mobile/README.md) examples.

- [Link another device](docs/identity.md) so the same person can work on a phone and laptop.
- [Attach a photo](docs/data.md#files) to a sighting and display it in the app.
- [Register an operator](docs/operators.md) to run several steps in one worker request.
- [Add an extension](docs/extensions.md) to enforce a rule on every device.

### Add voice or video calls

Enable the [calls extension](docs/calls.md#add-it) for your shared space. In a UI with
microphone access, `dial` starts a call or joins the one already in progress. It returns a
**line**, this device's connection to the call.

```js
const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
const line = await cero.calls.dial(book, { stream })
```

Now [follow the connected participants](docs/calls.md#follow-a-call) through `line.peers`.
Use `cero.calls.leave(line)` to leave locally or `cero.calls.end(line)` to end the call for everyone.

## Optional services

Direct sharing works without these services. Add one when your app needs it.

| Service                             | When to use it                                                                                                                                                       |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Mirror](services/mirror/README.md) | Members need to sync even when they are online at different times.                                                                                                   |
| [Relay](services/relay/README.md)   | Two devices cannot connect directly.                                                                                                                                 |
| [Pulse](services/pulse/README.md)   | The app is running and should sync rooms it has closed.                                                                                                              |
| [Push](services/push/README.md)     | Firebase should notify a phone while the app is closed. Run the gateway separately or with the [mirror's push profile](services/mirror/README.md#run-both-together). |

## Packages and development

[API reference](docs/api.md) · [Errors and logs](docs/errors.md) · [Changelog](CHANGELOG.md)

- [Cero](packages/cero/README.md) is the SDK for apps. It runs on Node.js and Bare.
- [Core](packages/core/README.md) provides the underlying [primitives](docs/core.md).
- [Tools](packages/tools/README.md) lets you inspect a running app during development.

Run the test suites and check the code and documentation from the repository root.

```sh
npm test
npm run test:node
npm run lint
```

Cero uses the [Pear](https://pears.com) stack by [Holepunch](https://holepunch.to). See
[How it works](docs/how-it-works.md) for replication, key rotation and conflict handling.

## License

Apache-2.0
