# Data

[Docs](README.md) · Previous: [Schema](schema.md) · Next: [Sharing](handles.md)

These calls read and write the data your [schema](schema.md) describes. Each takes a **ref**
first, such as `me.todos` or `room.messages`.

```js
const { data: todo } = await cero.put(me.todos, { text: 'Buy milk' })
await cero.set(me.todos, { id: todo.id, done: true })
const { data } = await cero.get(me.todos, todo.id)
console.log(data.text, data.done) // Buy milk true
await cero.del(me.todos, todo.id)
```

| To…                                  | Use                                                        |
| ------------------------------------ | ---------------------------------------------------------- |
| Add a row, or replace all its fields | [`put`](#add-a-row)                                        |
| Change only some fields              | [`set`](#change-a-row)                                     |
| Read a row or a page                 | [`get`](#read-rows) and [queries](#filter-search-and-page) |
| Follow a result as it changes        | [`watch`](#follow-changes)                                 |
| Remove a row                         | [`del`](#delete-a-row)                                     |
| Commit related writes together       | [`tx`](#batch-writes)                                      |
| Attach a file to a row               | [Files](#files)                                            |

## Add a row

`put` adds a row, or replaces the whole row with the same `id`.

```js
const { data: row } = await cero.put(me.todos, { text: 'call mum' })
// row also has id, index, createdAt, createdBy, updatedAt and updatedBy
await cero.put(me.todos, { id: 'weekly', text: 'water the plants' }) // your own id
```

Over an existing id, `put` keeps the row's `index`, `createdAt` and `createdBy`, and clears any
optional field you leave out. `updatedAt` and `updatedBy` record the time and verified author of
the last write. An undeclared field, or a missing `t.required` one, throws `INVALID` and names
the field. Inside a [hook](#react-to-writes), the same mistake makes the write that triggered
the hook fail.

## Change a row

```js
await cero.set(me.todos, { id: row.id, done: true }) // row from the block above
await cero.set(me.profile, { name: 'Ana' })
const { data: none } = await cero.set(me.todos, { id: 'nope' }, { upsert: false }) // null
```

`set` reads the row on this device, lays your fields over it and writes the whole row back,
keeping `createdAt`. If two devices set the same row at once, the last write wins every field,
not only the ones it changed. On a collection, `set` without an id adds a row like `put`. With
`{ upsert: false }`, a missing row resolves to `{ data: null }`.

### Extra data

Keep what you filter or index in its own field, and other optional data in a `t.json` field.

```js
// todos: t.collection({ text: t.required(t.string), done: t.bool, metadata: t.json })
const { data: todo } = await cero.put(me.todos, {
  text: 'Visit the library',
  metadata: { color: 'blue' }
})
await cero.set(me.todos, {
  id: todo.id,
  metadata: { ...todo.metadata, pinned: true }
})
const { data: open } = await cero.get(me.todos, { done: false })
```

A JSON value replaces the whole field, so spread the old value to keep its keys. A `set` that
leaves the field out keeps it.

## Read rows

```js
const { data: profile } = await cero.get(me.profile) // the record, or null
const { data: one } = await cero.get(me.todos, row.id) // the row, or null
const { data, size, limit, offset, total } = await cero.get(me.todos)
```

A list comes back in the order rows were added. Through an
[index](schema.md#look-rows-up-by-a-field), it is ordered by the index fields, then by id. A
range on the id comes back in id order and reads only that page, and `me.local` lists in id
order.

## Filter, search and page

A query matches field values, plus the keys below.

```js
await cero.get(me.todos, { done: false, limit: 20, offset: 20 }) // second page
await cero.get(me.todos, { reverse: true, limit: 20 }) // the newest 20
await cero.get(me.todos, { search: 'milk', fields: ['text'] })
```

On a collection you declared, an unknown field rejects with `INVALID`. A `status` filter also
takes a list of numbers.

| Key                      | Does                                                         |
| ------------------------ | ------------------------------------------------------------ |
| `limit`                  | The most rows to return.                                     |
| `offset`                 | How many matches to skip, `0` by default.                    |
| `reverse`                | Reverses the order: newest first on a plain list.            |
| `total`                  | `true` counts every match, even when `limit` fills the page. |
| `search`                 | Words that must all appear, ignoring case and accents.       |
| `fields`                 | The string fields `search` looks in.                         |
| `gt`, `gte`, `lt`, `lte` | Bounds on `id`, compared as strings.                         |

`limit` and `offset` take safe integers from zero up. Without `fields`, `search` looks in every
string field except `id`, `memberId`, `createdBy` and `updatedBy`.

In the result, `size` counts this page's rows and `limit` is `null` if unset. `total` counts all
matches, or is `null` when the page filled and Cero skipped the count. Generated ids are random,
so page in the order rows were added with `offset` and `limit`. Rows added or deleted between
reads can shift a page.

## Delete a row

```js
await cero.del(me.todos, row.id)
await cero.del(me.profile) // wipes the single
```

## Follow changes

`watch` takes the same query as `get`. It sends the current result, then a fresh snapshot
whenever a write on any device changes it.

```js
const todos = cero.watch(me.todos, { done: false })
todos.on('error', (err) => console.error(err.code))
todos.on('data', ({ data }) => console.log(data.length, 'open'))
```

Call `todos.destroy()` to stop. To stop several watches together, pass
`{ signal: controller.signal }` as the third argument and call `controller.abort()`.

**Follow one row** by its id. A deleted row gives `data: null`, and `break` stops the loop.
Closing the handle or aborting during the loop can throw `STREAM_DESTROYED`.

```js
for await (const { data } of cero.watch(me.todos, row.id)) {
  if (!data || data.done) break
}
```

**Show only changes.** With `changes: true`, each snapshot also lists `{ prev, next }` pairs. The
first has `reset: true` and lists every match as new. Skip it to react only to later updates.

```js
for await (const { reset, changes } of cero.watch(me.todos, { done: false, changes: true })) {
  if (reset) continue
  for (const { prev, next } of changes) {
    if (!next) console.log('Left the list', prev.id)
    else console.log(prev ? 'Edited' : 'Added', next.id)
  }
}
```

A slow reader gets the latest snapshot, with every change since its last one. See
[nearby devices](network.md#watch-nearby-devices) and [call participants](calls.md#follow-a-call).

## React to writes

A **hook** is a rule every device runs inside each write to a ref. `before` decides what gets
stored, and `after` makes the writes that follow from it.

```js
// rules.js, a plain-function extension: see Extensions
import { cero } from '@cero-base/cero/extensions'

// room also has seen: t.collection({ at: t.int })
export const rules = (me) => {
  return cero.hook(me.room.messages, {
    before: ({ op, row }) => {
      if (op === 'del') return // row is null on a delete
      if (!row.text?.trim()) return false // refused, on every device
      row.text = row.text.trim() // what every device stores
    },
    after: ({ op, row, memberId, put }) => {
      if (op !== 'del') return put(me.room.seen, { id: memberId, at: row.updatedAt })
    }
  })
}
```

Register `cero.hook` in an [extension's](extensions.md) setup. A type ref such as
`me.room.messages` covers every room of that type. Hooks run on builtins too: a join is a
`put` on `members`.

If `before` returns `false`, or either hook throws, the whole write fails with `REFUSED`. To
remove the hooks, call the function `cero.hook` returns, or pass `{ signal }` as the third
argument. Each hook gets a `ctx`:

| `ctx`                      | Is                                              |
| -------------------------- | ----------------------------------------------- |
| `op`                       | `put`, `set` or `del`; on an action, its name   |
| `name`                     | the ref's name                                  |
| `row`                      | the incoming row, `null` on a `del`             |
| `existing`                 | the stored row, or `null`                       |
| `id`                       | the row's id                                    |
| `memberId`, `role`         | who wrote it, and their role                    |
| `device`                   | the device that wrote it, its id in `devices`   |
| `ts`                       | the time of the write, the same on every device |
| `get`, `put`, `set`, `del` | read and write inside this write                |

On a collection, `cero.set` arrives as `put`, or as `set` with `{ upsert: false }`. `role` is
`owner`, `admin` or `member`, and on a builtin also `reader`, or `null` until the writer is a
member, as on a join.

**Inside a hook**, use the `ctx` methods: the app's `cero.` methods throw there.

- `ctx.put` makes the same id on every device and returns `{ data }`. `ctx.set` needs an id on a
  collection. `ctx.get` returns file ids, not resolved files.
- Writes inside a hook keep the original write's time, role and `own` rules. Readers can't write,
  so check `ctx.role` before writing on a join, or readers can't join.
- The writing device runs each hook twice, to check and to store. Use only `ctx.ts` and the
  write's data. Clocks, randomness and local state differ between devices.

### Control removals and role changes

On a removal or role change, `ctx.ranked` says whether the writer's rank allows it. A `before`
hook on `members` can overrule it.

| Return            | Effect                                                   |
| ----------------- | -------------------------------------------------------- |
| `'grant'`         | Allows the change even though the writer's rank doesn't. |
| `false`           | Refuses the change, even if another rule grants it.      |
| `true` or nothing | Keeps Cero's decision.                                   |

A grant can't authorize a reader, invent a role, or remove or demote the last owner.

```js
// room also has team: t.collection({ role: t.string })
cero.hook(me.room.members, {
  before: async ({ op, row, existing, ranked, memberId, get }) => {
    if (op !== 'del' && row?.role === existing?.role) return
    const { data: team } = await get(me.room.team, memberId)
    if (team?.role === 'admin') return 'grant' // an admin by the app's own record
    if (!ranked) return false
  }
})
```

## Batch writes

```js
await cero.tx(me, async (batch) => {
  await cero.put(batch.todos, { text: 'a' })
  await cero.put(batch.todos, { text: 'b' })
})
```

Writes through `batch` commit together. One through `me` commits on its own. Reads show
committed data. Two `set` calls on the same row keep both edits, and if both change one field,
the later value wins. Other writers can commit during the callback. [`cero.tx`](api.md#tx) runs
where Cero runs, not in a UI.

## Files

Store a file in the `files` builtin of the root or a handle.

```js
const { data: file } = await cero.put(me.files, {
  data: Buffer.from('hello'),
  type: 'text/plain',
  name: 'hello.txt'
})
// file: { id, name, type, size, url }
```

`data` holds the bytes, or a Readable stream in the worker. `type` is required: a media type in
printable ASCII, such as `image/jpeg`. `name` is optional. To attach a file to a row, store its
id in a `t.file` field, which reads back as `{ id, type, size, url }`:

```js
// bytes: a Buffer of the photo
// messages: t.collection({ text: t.string, photo: t.file }, { own: true })
const { data: photo } = await cero.put(room.files, { data: bytes, type: 'image/jpeg' })
const { data: message } = await cero.put(room.messages, { text: 'look', photo: photo.id })
const { data: saved } = await cero.get(room.messages, message.id)
await cero.set(room.messages, { ...saved, text: 'Look again' }) // keeps the same file
await cero.set(room.messages, { id: saved.id, photo: null }) // clears the reference
```

A `t.file` field takes an id or a file you read back, and stores the id. Editing the row doesn't
upload the bytes again or change the object you passed. Put a caption on the message, not the
file.

### File metadata

Declare `files: t.extend({ metadata: t.json })` once, at the top level, for the root and every
handle.

```js
const { data: photo } = await cero.put(room.files, {
  data: bytes,
  type: 'image/jpeg',
  metadata: { width: 1200, height: 800 }
})
const { data: edited } = await cero.set(room.files, {
  id: photo.id,
  metadata: { ...photo.metadata, alt: 'A red bus' }
})
await cero.put(room.messages, { text: 'Our ride', photo: edited })
```

A `set` on `files` updates the row without uploading new bytes, and keeps its id, uploader,
encryption key and creation time. Leave `metadata` out to keep it, pass a value to replace it,
or pass `null` to clear it. A `set` without an id throws, and an unknown id returns
`{ data: null }`. Read `room.files` by id for the full row. A photo in a message still resolves
to `{ id, type, size, url }`.

- A `url` works on this device until the app restarts. Store the id, and read the row again for
  a fresh one.
- A `url` fetches the bytes from the other members as it is read. To keep a file for offline, or
  to know when a large one has arrived, `await cero.download(room.files, file)`: it resolves with
  the file once all of it is on this device, and throws `TIMEOUT` when no reachable device has the
  rest.
- A `t.file` field resolves only a file from the same handle's `files`, or from the root's for a
  row in the root. To use a file in another handle, put its bytes there too. The bundled sync
  extensions do that for a `t.file` avatar. A string that is not a file id makes the write fail
  with `REFUSED`.
- `cero.del(me.files, id)` removes the row, not the bytes. Files are `own`: only the uploader, an
  admin or an owner can delete one.
- A member removed from a handle can't read files added after the handle rotates its key. See
  [How it works](how-it-works.md#encryption-and-key-rotation).

## Handle errors

```js
try {
  await cero.put(me.todos, { text: 'buy bread' })
} catch (err) {
  if (err.code !== 'NOT_WRITABLE' && err.code !== 'REFUSED') throw err
  console.log('you cannot write here')
}
```

| Code           | When                                                                  | Do                                                          |
| -------------- | --------------------------------------------------------------------- | ----------------------------------------------------------- |
| `NOT_WRITABLE` | This device can't write here: not admitted yet, removed, or a reader. | Show the handle read-only. `room.status` has `writable`.    |
| `BEHIND`       | The handle is on a newer app version.                                 | Ask for the update. `room.status` has `behind`. Reads work. |
| `UNSUPPORTED`  | The write uses a `t.later` addition the handle hasn't turned on.      | Leave it out. `cero.supports` says when it is on.           |
| `REFUSED`      | Your role, `own`, or a `before` hook said no.                         | Say the write isn't allowed.                                |
| `INVALID`      | An unknown field, a missing required one, or a bad value.             | Fix the call.                                               |
| `UNKNOWN`      | `cero.open(ref, { id })` with an id not in your list.                 | Read the list again.                                        |

Don't show `err.message` as it is: it starts with the code. [Errors](errors.md) lists every code.

## Next

- [Sharing](handles.md) to put these rows in a handle other people see.
- [Extensions](extensions.md) to register hooks and reuse your own functions.
- [API reference](api.md) for every signature and option.
