# Cero Base

Cero Base is a JavaScript toolkit for building apps that work offline. Use it for a
field notebook, a team checklist or a shared photo album. Each device saves changes
locally and shares encrypted updates over the internet or nearby over Bluetooth.

[Quick start](#quick-start) · [Cheat sheet](docs/cheatsheet.md) · [Read and edit data](#read-and-edit-data) · [Add features](#add-features) · [All guides](docs/README.md)

## Quick start

Build a notebook that two people can use together. Ana records a bird sighting. Leo joins
by invitation and sees it on his device. You can simulate both devices on one computer
without setting up a database server.

Use Node.js 22 or newer and an internet connection so the devices can find each other.
From the root of this **4.0 source checkout**, run these commands.

```sh
npm install
mkdir field-notes
cd field-notes
```

Upgrading from 3.x? Back up your data and use separate directories for the 4.x spec and
store. Read the [migration guide](docs/api.md#upgrading-from-311) before opening existing data.

### 1. Describe the data

Create **`build.js`**. The schema says each notebook holds a collection of sightings.
The build turns this description into a **spec** that both devices use.

```js
// build.js
import { t } from '@cero-base/cero'
import { build } from '@cero-base/cero/build'

const schema = {
  notebook: {
    sightings: t.collection({ bird: t.string, place: t.string })
  }
}

await build('./spec', schema)
```

Run `node build.js` now and whenever you change the schema. Keep the generated `spec/`
directory between builds of your app.

### 2. Save a sighting and share it

Create **`app.js`**. Each person has their own identity and private data directory.
Ana creates a notebook and adds a sighting. Leo joins with the invite and watches
the collection until the first sighting arrives.

```js
// app.js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const ana = await cero('./ana', spec)
const leo = await cero('./leo', spec)

try {
  const book = await cero.open(ana.notebook, { name: 'River trail' })
  await cero.put(book.sightings, { bird: 'Toucan', place: 'Bridge' })

  const invite = await cero.invite(book)
  const joined = await cero.open(leo.notebook, { invite })

  for await (const { data } of cero.watch(joined.sightings)) {
    if (!data.length) continue
    console.log(data[0].bird, 'at', data[0].place)
    break
  }
} finally {
  await cero.close(leo)
  await cero.close(ana)
}
```

### 3. Run it

```sh
node app.js
```

You should see **`Toucan at Bridge`**. Leo read the sighting from his own copy.
Each run creates a new notebook. The data stays on disk after the app closes.
Keep `ana/` and `leo/` private and out of version control.

In a real app, each device opens just its own identity, usually called `me`. Share the
invite privately. Use `{ name }` to create a notebook, `{ invite }` to join one and
`{ id }` to reopen one you already have. [Sharing](docs/handles.md) covers members and roles.

## Read and edit data

A notebook is a **handle**, a shared space with its own members and encryption key.
`book.sightings` is a **ref**. It tells Cero which collection to use. While the book is
open, the same five verbs work on any collection you define.

| Goal                           | Call                                              |
| ------------------------------ | ------------------------------------------------- |
| Add a sighting                 | `await cero.put(book.sightings, { bird, place })` |
| Read the first 20              | `await cero.get(book.sightings, { limit: 20 })`   |
| Follow that page as it changes | `cero.watch(book.sightings, { limit: 20 })`       |
| Edit one field                 | `await cero.set(book.sightings, { id, place })`   |
| Delete a sighting              | `await cero.del(book.sightings, id)`              |

Read `result.data` for the row or list. A watch gives you the current result first and
then updates. Cero records the ID, time and author in `id`, `createdAt` and `createdBy`.
See [Data](docs/data.md) for filters, pagination, files and transactions.

## Add features

### Work nearby without internet

Turn on Bluetooth discovery in both apps. The watch gives you the current list, then
updates it when a device connects, changes its name or disconnects.

```js
await cero.discover(me, true)
const peers = cero.watch(me.nearby)
peers.on('error', (err) => console.error(err.code))
peers.on('data', ({ data }) => console.log(data.map((peer) => peer.name ?? 'Nearby device')))
```

Call `peers.destroy()` when the screen closes. [Check Bluetooth permissions](docs/network.md#sync-nearby-over-bluetooth)
if the list stays empty. People still need an invite to join the notebook.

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

Run the [verbs example](packages/cero/example/verbs.js) on a private test network to exercise
all 29 app verbs and six call controls. It simulates WebRTC and Bluetooth.

```sh
node packages/cero/example/verbs.js
npm test
npm run test:node
npm run lint
```

Cero uses the [Pear](https://pears.com) stack by [Holepunch](https://holepunch.to). See
[How it works](docs/how-it-works.md) for replication, key rotation and conflict handling.

## License

Apache-2.0
