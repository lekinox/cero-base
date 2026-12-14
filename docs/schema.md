# Schema

[Docs](README.md) · Previous: [Quickstart](quickstart.md) · Next: [Data](data.md)

A schema describes the data your app stores and who shares it. Start by deciding where
each record belongs.

```js
// schema.js
import { t } from '@cero-base/cero'

export const schema = {
  profile: t.single({ name: t.string }),
  todos: t.collection({ text: t.required(t.string), done: t.bool }),
  room: {
    profile: t.single({ name: t.string }),
    messages: t.collection({ text: t.string }, { own: true })
  },
  local: { drafts: t.collection({ text: t.string }) }
}
```

| Where the data belongs   | Where to declare it | How to access it                |
| ------------------------ | ------------------- | ------------------------------- |
| All devices of this user | At the top level    | `me.profile`, `me.todos`        |
| Members of one room      | Inside `room`       | `room.profile`, `room.messages` |
| Only this device         | Inside `local`      | `me.local.drafts`               |

Each room gets its own copy of the collections declared inside `room`. After editing the
schema, [build the spec](#build-the-spec) before opening the app.

[Field types](#pick-a-field-type) · [Indexes](#look-rows-up-by-a-field) · [Reserved names](#reserved-names) · [Updating a shipped schema](#change-a-schema-that-shipped)

## Singles and collections

Everything you store is one of two kinds:

- A **single** is one record, such as a profile or the app's settings. There is exactly one per
  context: `me.settings` is yours, on every device you link, and `room.profile` belongs to each
  handle, the same for all its members.
- A **collection** holds many rows, such as todos or messages. Every row has an `id`, and you add,
  change, find and delete rows one at a time.

```js
const schema = {
  settings: t.single({ theme: t.string, compact: t.bool }),
  todos: t.collection({ text: t.string, done: t.bool })
}
```

```js
// me from cero('./data', spec), see the quickstart
await cero.set(me.settings, { theme: 'dark' }) // merges into the one record
const { data: settings } = await cero.get(me.settings) // the record, or null

const { data: todo } = await cero.put(me.todos, { text: 'buy milk' }) // adds a row
await cero.set(me.todos, { id: todo.id, done: true }) // changes that row
const { data: open } = await cero.get(me.todos, { done: false }) // a list of rows
await cero.del(me.todos, todo.id) // deletes it
```

|        | Single                                            | Collection                                                                                          |
| ------ | ------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Holds  | one record                                        | many rows, each with an `id`                                                                        |
| Add    | nothing to add: `set` writes it                   | `cero.put(ref, row)`: a new row, or replaces the whole row with that `id`                           |
| Change | `cero.set(ref, fields)`: merges into the record   | `cero.set(ref, { id, ...fields })`: merges into that row                                            |
| Read   | `cero.get(ref)`: `{ data }`, the record or `null` | `cero.get(ref, id)`: `{ data }`, the row or `null`. `cero.get(ref, query)`: `{ data, total, size }` |
| Delete | `cero.del(ref)` wipes the record                  | `cero.del(ref, id)` deletes that row                                                                |
| Follow | `cero.watch(ref)`                                 | `cero.watch(ref, query)`                                                                            |

`put` is for collections only: on a single it throws `INVALID`, and a single is written with `set`. A single has no `id` and no fields
of Cero's. Every row of a collection also carries fields Cero writes, which you can't declare
yourself:

| Field       | Is                                                                   |
| ----------- | -------------------------------------------------------------------- |
| `id`        | a string, generated unless you pass one                              |
| `createdBy` | the member who created the shared row                                |
| `updatedBy` | the member who last wrote the shared row                             |
| `index`     | a number per collection, rising as rows are added; kept on overwrite |
| `createdAt` | milliseconds, the first write of the row                             |
| `updatedAt` | milliseconds, its latest write                                       |

[Data](data.md) covers every call in full: queries, paging, search and watching.

## Pick a field type

| Marker                   | Holds                                                         | Unset reads |
| ------------------------ | ------------------------------------------------------------- | ----------- |
| `t.string`               | text                                                          | `null`      |
| `t.uint`, `t.int`        | a whole number, unsigned or signed                            | `0`         |
| `t.bool`                 | `true` or `false`                                             | `false`     |
| `t.bytes`                | a buffer                                                      | `null`      |
| `t.json`                 | any JSON value                                                | `null`      |
| `t.fixed32`, `t.fixed64` | a buffer of exactly 32 or 64 bytes                            | `null`      |
| `t.file`                 | a file id or resolved file, read as `{ id, type, size, url }` | `null`      |

Every field is optional, and falsy values are not stored: a string written as `''` reads back
`null`. `t.required(t.string)` makes a field required: a write that leaves it unset throws
`INVALID`, naming the field. A `t.file`
field holds the id of an upload, see [Files](data.md#files).

## Let only the author change a row

```js
const schema = { notes: t.collection({ text: t.string }, { own: true }) }
```

With `own`, anyone who may write adds rows, but only the author, or a member with the remove
permission (admins and owners), changes or deletes one. Without it, everyone who may write edits
every row. [Sharing](handles.md) explains roles.

## Push a notification on a write

```js
const schema = {
  room: { messages: t.collection({ text: t.string }, { push: true }) }
}
```

With `push`, a write to the collection, single or action pushes a notification to the other
members' devices through the handle's mirror, while their app is dead too. Refs without it never
push. The schema says only which refs push: what a notification says is the app's, in its push
worker, where its other strings live; the written row rides along when it fits the push, so the
worker can show it. [Network](network.md#push-notifications) has the
setup. Declaring `push` changes nothing stored, so the contract stays.

## Look rows up by a field

```js
const schema = {
  todos: t.collection({ text: t.string, done: t.bool }, { indexes: { 'by-done': ['done'] } })
}
```

A query whose equality fields are exactly an index's fields reads through it, here
`cero.get(me.todos, { done: false })`. Through an index, rows come back ordered by the index
fields, then id, and `reverse` and `limit` follow that order. Every collection outside `local`
also has an index on `index`, so `{ reverse: true, limit: 20 }` reads only the newest 20 rows.

## Share a space with other people

```js
const schema = {
  room: {
    profile: t.single({ name: t.string }),
    messages: t.collection({ text: t.string })
  }
}
```

A plain object declares a handle type: a space you open, share by invite and remove people from.
The examples call theirs `room`. Each handle also has its own builtins, `room.members` and the rest.
Handle types nest one level: a plain object inside one is dropped without an error.
[Sharing](handles.md) opens and shares them.

## Keep data on this device

```js
// me from cero('./data', spec), see the quickstart
await cero.put(me.local.drafts, { text: 'half a thought' })
```

`local` holds collections and singles that stay on this device, at `me.local.<name>`. They have no
hooks, batches, actions or `t.file`, and lists come back in id order. Cero keeps its own device data there, so these names are taken: `master`,
`device`, `keypair`, `handle-keypairs`, `joins`, `inbox`, `outbox`, `environment`, `serving`,
`topics`.

## Add fields to a builtin

```js
const schema = { members: t.extend({ bio: t.string }) }
```

Every scope, the root and each handle, has the builtins `members`, `devices`, `invites`,
`requests`, `handles` and `files`. `t.extend` adds fields to one. Put it at the top level: it
extends that builtin in every scope, and inside a handle type it is ignored. Redeclaring a
builtin's own field fails the build. On `members`, Cero reserves `status` for
[reads by id](handles.md#check-membership). On `files`, `data`, `type`, `size` and `url` are
reserved for the upload and its resolved values. Use `files: t.extend({ metadata: t.json })`
for [file metadata](data.md#file-metadata).

The bundled extensions add fields too. `sync('profile')` declares `profile: t.single({ name, avatar })`
and copies `name` and its `fields` onto your row in `members`. To add a profile field, list it in
`fields`, and every member sees it, or declare `profile` yourself with it: a field outside `fields`
stays on `me.profile`, on your devices only. `profile` is not a builtin, so `t.extend` cannot add to
it. A `t.file` field is copied with its file, so it resolves in every handle. See
[the two that ship](extensions.md#the-two-that-ship).

## Reserved names

A name reserved by Cero causes `build` to reject with `INVALID`. The error identifies the name to change.

- A collection field named `id`, `index`, `createdAt`, `createdBy`, `updatedAt` or
  `updatedBy`. Local collections omit actor fields. App collections may define `memberId`
  to identify the member the row describes. Singles and builtin extensions reserve `memberId`. Extensions of `handles` reserve `status` and `removedBy`, `requests` reserves `status`
  and `expiresAt`, and `invites` reserves `expiresAt`.
- A ref named like a builtin of its scope: `members`, `devices`, `invites`, `requests`,
  `handles`, `files` and `status` at the root and in a handle type, and `nearby`, `topics` and `logs`
  at the root. In `local`, the names listed [above](#keep-data-on-this-device).
- A ref named like something Cero stores or sends under that name, such as `member`, `invite`,
  `epochs` or `counters`.
- A ref whose writes would take one of Cero's: an action named `accept`, or a collection named
  `member`, whose `add-member` Cero already has.
- A name the root, a handle, the local store or the client in a UI carries, such as `id`, `name`,
  `type`, `kind`, `ctx`, `store`, `database`, `shared`, `sync`, `parent`, `children`, `device`,
  `identity`, `network`, `spec`, `signal`, `root`, `close`, `on` or the operators `put`, `set`, `get`, `del`, `watch` and `call`, and any
  name that starts with `_`.
- A handle type whose name is not a letter followed by letters, digits or `_`: `chatRoom` builds,
  `chat-room` does not.

## Declare an action

```js
const schema = { archive: t.action({ until: t.int }) }
```

```js
await cero.call(me.archive, { until: Date.now() }) // throws INVALID until it has a handler
```

An action is a named write with a payload and no row, and `cero.call` resolves `undefined`. What
it does is its handler, an `after` hook registered in an extension:
[Give an action its handler](extensions.md#give-an-action-its-handler). An action in a handle type
is called on a handle, `cero.call(room.archive, data)`.

## Build the spec

```js
// build.js
import { build } from '@cero-base/cero/build'
import { schema } from './schema.js'

await build('./spec', schema)
```

`spec/index.js` exports `spec` for an in-process app. A split app can import
`serve` from `./spec/worker.js` and `cero` from `./spec/client.js`. See [Apps](apps.md). The build fails on an unknown field
type, a bad `t.extend`, a [reserved name](#reserved-names), or a change that would break stored
rows.

| Option       | Default         | Does                                                                                                                                                                |
| ------------ | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `extensions` | the bundled two | A module path, resolved from the spec directory, whose `extensions` list the spec imports; or a list, folded into the schema only. See [Extensions](extensions.md). |
| `ns`         | `'cero'`        | The namespace of the emitted ids.                                                                                                                                   |

## Change a schema that shipped

```js
const v1 = { todos: t.collection({ text: t.string, done: t.bool }) }
// a new field goes at the end
const v2 = { todos: t.collection({ text: t.string, done: t.bool, due: t.int }) }
```

**Append optional fields.** Storage uses field positions. Reordering fields of the same
type can pass the build and swap their values in every existing row.

| Change to a shipped schema                                | What to do                                                      |
| --------------------------------------------------------- | --------------------------------------------------------------- |
| Add a field                                               | Put it last. Old rows lack it, so `t.required` fails the build. |
| Rename, remove or change a field's type or requirement    | Keep the old field. Add a new one for the new data.             |
| Change `own`                                              | Create a new collection.                                        |
| Remove a collection, single or action, or change its kind | Keep the original declaration so old writes can replay.         |

Commit `spec/` and rebuild over it for the same 4.x app. A failed build leaves it intact.
[Moving from 3.x](api.md#upgrading-from-311) requires a separate spec and store.

`spec/contract.json` tracks one app version. A build increments it when storage or
write behavior changes. Read-only computations and UI transport changes leave it alone.
A new index includes existing rows on the next open.

### A handle's version

```js
const { data } = await cero.get(room.status)
if (data.behind) console.log('Update required for version', data.behind)
```

The root and each handle have their own `status.version`. An owner or admin on a newer
build upgrades a handle by opening it.

- **`UNSUPPORTED`** means a write uses a feature the handle hasn't enabled. Default values such as `null`, `false`, `0` and `''` can still round-trip.
- **`BEHIND`** means this build is too old to write. Reads continue. A root that's behind affects every handle. [Watch for updates](network.md#mixed-app-versions).

### Hold back what a release adds

Use `t.later` when older devices still need to write. Check support before showing the feature.

```js
const v3 = {
  todos: t.collection({ text: t.string, done: t.bool, due: t.int, tag: t.later(t.string) }),
  visits: t.later(t.collection({ date: t.string }))
}
```

```js
if (await cero.supports(me.todos, 'tag')) showTags()
if (await cero.supports(me.visits)) showVisits()
```

- Hold back fields (including `t.extend`), collections, singles or actions. Handle types, indexes and extension changes cannot be deferred separately.
- Changes activate in release order. Hold back everything added alongside or after a deferred change. Already active features must stay active.
- Remove `t.later` in a later release. An owner or admin opening the handle with that build enables the feature.

## Next

- [Data](data.md) to write, query and watch what you described.
- [Sharing](handles.md) to open a handle and invite people.
- [Extensions](extensions.md) to give actions their handlers and reuse schema.
