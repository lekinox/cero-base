# Schema

[Docs](README.md) · Previous: [Quickstart](quickstart.md) · Next: [Data](data.md)

A schema lists the data your app stores and who shares each part. [Data](data.md) and
[Sharing](handles.md) use this one too:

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

| Who has the data         | Where to declare it | How you reach it                |
| ------------------------ | ------------------- | ------------------------------- |
| You, on all your devices | At the top level    | `me.profile`, `me.todos`        |
| Everyone in one room     | Inside `room`       | `room.profile`, `room.messages` |
| Only this device         | Inside `local`      | `me.local.drafts`               |

`me` is you on this device, as `cero()` returns it in the [quickstart](quickstart.md), and `room`
is a room you opened. A name such as `me.todos` is a **ref**, which points at one table. Each room
has its own copy of what `room` declares. After a schema change, [build the spec](#build-the-spec)
before you open the app.

[Field types](#pick-a-field-type) · [Indexes](#look-rows-up-by-a-field) · [Reserved names](#reserved-names) · [Changing a shipped schema](#change-a-schema-that-shipped)

## Singles and collections

- A **single** is one record, such as a profile. `me.profile` is the same on all your devices.
  `room.profile` is one per room, the same for everyone in it.
- A **collection** holds many rows, such as todos or messages. Every row has an `id`, and you
  write and read rows one at a time.

```js
await cero.set(me.profile, { name: 'Ana' }) // merges into the one record
const { data: profile } = await cero.get(me.profile) // the record, or null

const { data: todo } = await cero.put(me.todos, { text: 'buy milk' }) // adds a row
await cero.set(me.todos, { id: todo.id, done: true }) // changes that row
const { data: open } = await cero.get(me.todos, { done: false }) // a list of rows
await cero.del(me.todos, todo.id) // deletes it
```

|        | Single                  | Collection                                    |
| ------ | ----------------------- | --------------------------------------------- |
| Add    | `set` writes it         | `cero.put(ref, row)`                          |
| Change | `cero.set(ref, fields)` | `cero.set(ref, { id, ...fields })`            |
| Read   | `cero.get(ref)`         | `cero.get(ref, id)` or `cero.get(ref, query)` |
| Delete | `cero.del(ref)`         | `cero.del(ref, id)`                           |
| Follow | `cero.watch(ref)`       | `cero.watch(ref, query)`                      |

`set` merges your fields into what is stored. `put` writes a whole row, new or replacing the one
with that `id`, and throws `INVALID` on a single.

Cero writes these fields on every collection row. You can't declare them, and a single has none.

| Field       | Holds                                                    |
| ----------- | -------------------------------------------------------- |
| `id`        | a string, generated unless you pass one                  |
| `createdBy` | the member who created the row (not in `local`)          |
| `updatedBy` | the member who last wrote the row (not in `local`)       |
| `index`     | a number that rises as rows are added, kept on overwrite |
| `createdAt` | the time of the first write, in milliseconds             |
| `updatedAt` | the time of its latest write, in milliseconds            |

A **member** is a person, the same on all their devices. Your member id is `me.id`.

## Pick a field type

| Marker                   | Holds                                     | Unset reads |
| ------------------------ | ----------------------------------------- | ----------- |
| `t.string`               | text                                      | `null`      |
| `t.uint`, `t.int`        | a whole number, unsigned or signed        | `0`         |
| `t.bool`                 | `true` or `false`                         | `false`     |
| `t.bytes`                | a buffer                                  | `null`      |
| `t.json`                 | any JSON value                            | `null`      |
| `t.fixed32`, `t.fixed64` | a buffer of exactly 32 or 64 bytes        | `null`      |
| `t.file`                 | a file, read as `{ id, type, size, url }` | `null`      |

Every field is optional. Cero doesn't store falsy values, so a string written as `''` reads back
as `null`. `t.required(t.string)` makes a field required. A write that leaves it unset throws
`INVALID` and names the field. A `t.file` field holds the id of an [upload](data.md#files).

## Let only the author change a row

Pass `{ own: true }`, as `room.messages` does, when everyone may add rows but only the author may
change them. Admins and owners, who have the remove permission, can also change or delete any
row. Without `own`, everyone who may write can edit every row. [Sharing](handles.md#set-roles)
explains roles.

## Push a notification on a write

Use `push` to notify the other members' phones of a write, even while their app is closed.

```js
const schema = {
  room: { messages: t.collection({ text: t.string }, { own: true, push: true }) }
}
```

Each write then pushes a notification through the room's **mirror**, an always-on peer that keeps
the room's data while members are offline. Singles and actions take `push` too. Your app's push
worker decides what the notification says, and gets the written row when it fits in the push.
[Network](network.md#push-notifications) has the setup. `push` changes nothing stored, so the
[contract](#change-a-schema-that-shipped) stays the same.

## Look rows up by a field

An index makes queries on a field faster.

```js
const schema = {
  todos: t.collection(
    { text: t.required(t.string), done: t.bool },
    { indexes: { 'by-done': ['done'] } }
  )
}
```

A query reads through an index when its equality fields are exactly the index's fields, as
`cero.get(me.todos, { done: false })` does here. Rows come back ordered by the index fields, then
by id, and `reverse` and `limit` follow that order. Every collection outside `local` also has an
index on `index`, so `{ reverse: true, limit: 20 }` reads only the newest 20 rows.

## Share a space with other people

A plain object in the schema, such as `room` above, declares a **handle type**: a kind of space
you open, share by invite and remove people from. Each such space is a **handle**.

Each handle also gets its own [builtins](#add-fields-to-a-builtin), such as `room.members`.
Handle types nest one level only: Cero drops a plain object inside a handle type without an
error. [Sharing](handles.md) shows how to open and share them.

## Keep data on this device

Declare data inside `local` when it should never leave this device.

```js
await cero.put(me.local.drafts, { text: 'half a thought' })
```

Local collections and singles live at `me.local.<name>`. They have no
[hooks](data.md#react-to-writes), [batches](data.md#batch-writes), [actions](#declare-an-action) or
`t.file`, and lists come back in id order. Cero keeps its own device data in `local` too, so
these names are taken: `master`, `device`, `keypair`, `handle-keypairs`, `joins`, `inbox`,
`outbox`, `environment`, `serving`, `topics`, `told`, `asks` and `pending-tasks`.

## Add fields to a builtin

The root and each handle come with builtin collections: `members`, `devices`, `invites`,
`requests`, `handles` and `files`. `t.extend` adds your own fields to one.

```js
const schema = { members: t.extend({ bio: t.string }) }
```

Put `t.extend` at the top level, and it extends that builtin in the root and in every handle.
Inside a handle type it is ignored. Redeclaring a builtin's own field fails the build, and so do
these:

- `memberId`, on any builtin.
- `status` on `members`, which Cero adds when you [read a member by id](handles.md#check-membership).
- `data`, `type`, `size` and `url` on `files`, which hold the upload and what it resolves to.

For file metadata, use `files: t.extend({ metadata: t.json })`, as in
[File metadata](data.md#file-metadata).

[Extensions](extensions.md#the-two-that-ship) add fields too, and two ship with Cero, on by
default. One, `sync('profile')`, declares `profile: t.single({ name, avatar })` and copies `name`
and its `fields` (`avatar` by default) onto your row in `members` in every handle. List a profile
field in `fields` to show it to every member. A field you declare on `profile` outside `fields`
stays on your devices. `profile` is not a builtin, so `t.extend` can't add to it. A `t.file` field
is copied with its file, so it resolves in every handle.

## Reserved names

`build` rejects a name Cero uses with `INVALID`, and the error names it. These are taken:

- **Collection fields:** `id`, `index`, `createdAt`, `createdBy`, `updatedAt` and `updatedBy`.
  A collection may declare `memberId` to name the member a row describes. A single or a
  `t.extend` may not.
- **A builtin's own fields**, such as `status` on `handles` and `expiresAt` on `invites`.
- **Refs named like a builtin of their scope:** `members`, `devices`, `invites`, `requests`,
  `handles`, `files` and `status`, at the root and in a handle type. At the root, also `nearby`,
  `topics` and `logs`. In `local`, the names listed [above](#keep-data-on-this-device).
- **Refs named like something Cero stores or sends**, such as `member`, `invite`, `epochs` or
  `counters`.
- **Refs whose writes would clash with Cero's own**, such as an action named `accept`.
- **Names a handle, the root or a UI client carries**, such as `id`, `name`, `type`, `kind`,
  `ctx`, `store`, `database`, `shared`, `sync`, `parent`, `children`, `device`, `identity`,
  `network`, `spec`, `signal`, `root`, `close`, `on`, the operators `put`, `set`, `get`, `del`,
  `watch` and `call`, and any name that starts with `_`.
- **Handle type names** that are not a letter followed by letters, digits or `_`: `chatRoom`
  builds, `chat-room` does not.

## Declare an action

An action is a named write that carries a payload but stores no row.

```js
const schema = { archive: t.action({ until: t.int }) }
```

```js
await cero.call(me.archive, { until: Date.now() }) // throws INVALID until it has a handler
```

`cero.call` resolves `undefined`. Its handler, an `after` hook you register in an extension, does
the work: see [Give an action its handler](extensions.md#give-an-action-its-handler).
An action in a handle type is called on a handle: `cero.call(room.archive, data)`.

## Build the spec

The build turns your schema into a **spec**, the generated files your app opens.

```js
// build.js
import { build } from '@cero-base/cero/build'
import { schema } from './schema.js'

await build('./spec', schema)
```

`spec/index.js` exports `spec` for an app that runs Cero in one process. An app split into a UI
and a worker imports `serve` from `./spec/worker.js` and `cero` from `./spec/client.js`. See
[Apps](apps.md). The build fails on an unknown field type, a bad `t.extend`, a
[reserved name](#reserved-names), or a change that would break stored rows.

| Option       | Default                                            | Does                                                                                        |
| ------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `extensions` | the [bundled two](extensions.md#the-two-that-ship) | A module path the spec imports, resolved from `spec/`, or a list you also pass to `cero()`. |
| `ns`         | `'cero'`                                           | The namespace of the generated ids.                                                         |

## Change a schema that shipped

Devices keep rows written with the old schema. Commit `spec/` and build over it each time. The
build then keeps each field where stored rows expect it, so you can add optional fields and
reorder fields freely.

```js
const v1 = { todos: t.collection({ text: t.required(t.string), done: t.bool }) }
const v2 = { todos: t.collection({ text: t.required(t.string), done: t.bool, due: t.int }) }
```

A change that would break stored rows fails the build and leaves `spec/` as it was:

| Change that fails the build                               | What to do instead                                  |
| --------------------------------------------------------- | --------------------------------------------------- |
| Remove, rename or retype a field, or change `t.required`  | Keep the old field. Add a new one for the new data. |
| Add a `t.required` field                                  | Add it optional: old rows lack it.                  |
| Change `own`                                              | Create a new collection.                            |
| Remove a collection, single or action, or change its kind | Keep the original declaration.                      |

`spec/contract.json` holds your app's **contract**, a version number for what it stores. A build
raises it when storage or the meaning of a write changes. Read-only computations and changes to
how a UI talks to its worker leave it alone. A new index includes existing rows the next time the
app opens.

### A handle's version

The root and each handle have their own `status.version`, the app version their data is at. An
owner or admin on a newer build moves a handle up by opening it.

```js
const { data } = await cero.get(room.status)
if (data.behind) console.log('Update required for version', data.behind)
```

- **`UNSUPPORTED`** means the write uses something the handle hasn't
  [turned on](#hold-back-what-a-release-adds) yet. Empty values
  such as `null`, `false`, `0` and `''` still go through.
- **`BEHIND`** means this build is too old to write to the handle. Reads keep working. When the
  root is behind, every handle is too. See [Mixed app versions](network.md#mixed-app-versions).

### Hold back what a release adds

Use `t.later` when older devices still need to write. Check support before showing the feature.

```js
const v3 = {
  todos: t.collection({
    text: t.required(t.string),
    done: t.bool,
    due: t.int,
    tag: t.later(t.string)
  }),
  visits: t.later(t.collection({ date: t.string }))
}
```

```js
if (await cero.supports(me.todos, 'tag')) showTags()
if (await cero.supports(me.visits)) showVisits()
```

- You can hold back fields (`t.extend` fields included), collections, singles and actions.
  Handle types, indexes and changes to extensions can't be held back on their own.
- Additions turn on in release order. Hold back everything added alongside or after a held-back
  one. Something already on can't be held back.
- Remove `t.later` in a later release. The addition turns on when an owner or admin opens the
  handle with that build.

## Next

- [Data](data.md) to write, query and watch what you described.
- [Sharing](handles.md) to open a handle and invite people.
- [Extensions](extensions.md) to give actions their handlers and reuse schema.
