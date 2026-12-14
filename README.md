# Cero Base

Cero Base is a JavaScript toolkit for building apps that work offline. The
[Cero SDK](packages/cero/README.md) saves data on each device and syncs encrypted
changes directly with the people you invite. It runs on Node.js and Bare.

[Quick start](#quick-start) · [Read and edit data](#read-and-edit-data) · [Add features](#add-features) · [All guides](docs/README.md)

## Quick start

Build a field notebook on one computer. Ana records a bird sighting offline, then
shares the notebook with Leo. You'll see a change Ana makes while Leo is away
appear in his copy when he reconnects.

You'll need **Git, Node.js 22 or newer and npm**. After the install, you can
finish the walkthrough offline. You don't need to set up a database server.

### 1. Install Cero from source

This walkthrough uses the 4.x API in this repository. If you already have a checkout,
start at `npm install` in its root.

```sh
git clone https://github.com/lekinox/cero-base.git
cd cero-base
npm install
```

Create a folder for the example. Keep both identities and their data out of Git.

```sh
mkdir field-notes
cd field-notes
printf 'ana/\nleo/\n' >> .gitignore
```

Run the remaining commands in `field-notes/`. If you're upgrading from 3.x, follow
the [migration guide](docs/api.md#upgrading-from-311) before opening existing data.

### 2. Define a sighting

Create **`build.js`**. The schema gives each notebook a collection of sightings
with two fields, `bird` and `place`.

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

Both devices use the files generated in `spec/`. Keep this directory and rerun
`node build.js` when you change the [schema](docs/schema.md).

### 3. Save a sighting offline

Create **`app.js`**. The first run creates Ana's identity in `ana/` and opens a new
notebook. Later runs reopen the same notebook by ID. The empty `bootstrap` list
keeps this step off the public network.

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

```sh
node app.js
```

You should see **`Toucan at Bridge`**. The sighting stays in `ana/` after the app exits.

### 4. Edit the sighting and read it back

Pass a new place to `app.js`. Then run it again without an argument.

```sh
node app.js Pond
node app.js
```

```text
Toucan at Pond
Toucan at Pond
```

The first command uses `cero.set` to change only the place. The second reads the
sighting with `cero.get`. Seeing `Pond` again tells you the edit survived a restart.

### 5. Share the notebook with Leo

Create **`share.js`**. It runs both identities on a private test network on your
computer. Ana invites Leo as a reader the first time. After that, Leo reopens his
copy by ID.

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

Let Leo read the sighting. Once `share.js` exits, change the place while Leo is
offline. Run `share.js` again to see his copy catch up.

```sh
node share.js
node app.js Lake
node share.js
```

```text
Leo sees Toucan at Pond
Toucan at Lake
Leo sees Toucan at Lake
```

[`cero.watch`](docs/data.md#follow-changes) gives Leo the current sighting, then
updates. The loop stops when his copy matches Ana's. To try this with two people,
[run the terminal chat](example/chat-terminal/README.md) and send the invite privately.

## Read and edit data

The [data methods](docs/data.md) work on any collection. In `app.js`, `ref` points to
`book.sightings`. Paste either example after `console.log` inside the `try` block,
then run `node app.js` again.

<details>
<summary>Save two sightings and filter a page</summary>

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

</details>

<details>
<summary>Delete a sighting by ID</summary>

Omit `id` to let Cero generate one. Use the returned ID to delete just that row.

```js
const { data: draft } = await cero.put(ref, { bird: 'Egret', place: 'Creek' })
await cero.del(ref, draft.id)
const { data: missing } = await cero.get(ref, draft.id)
console.log(missing) // null
```

</details>

## Add features

- [Attach a photo](docs/data.md#files) to a sighting.
- [Link another device](docs/identity.md) so Ana can use her notebook on a phone and a laptop.
- [Choose an invite role](docs/handles.md#invite-someone) to let another person add sightings.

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

Follow the [app guide](docs/apps.md) to run storage and networking in a worker.
Try the [Electron](example/chat-desktop/README.md) or [Expo](example/chat-mobile/README.md)
example to see how a UI reads and writes data.

## Development

From the repository root, run the [SDK demo](packages/cero/example/verbs.js) on a
private network with temporary storage. Look for `# ok` at the end.

```sh
node packages/cero/example/verbs.js
```

Run `npm test` for Bare, `npm run test:node` for Node.js or `npm run lint` to check the code and docs.

[All guides](docs/README.md) · [API reference](docs/api.md) · [Troubleshooting](docs/errors.md) · [Developer tools](packages/tools/README.md) · [Changelog](CHANGELOG.md)

## License

Apache-2.0
