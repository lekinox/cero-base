# Data

[Docs](README.md) · Previous: [Schema](schema.md) · Next: [Sharing](handles.md)

The examples use `me.todos` from the [schema guide](schema.md). The first argument
to each verb is a **ref**, such as `me.todos` or `room.messages`.

```js
const { data: todo } = await cero.put(me.todos, { text: 'Buy milk' })
await cero.set(me.todos, { id: todo.id, done: true })
const { data } = await cero.get(me.todos, todo.id)
console.log(data.text, data.done) // Buy milk true
await cero.del(me.todos, todo.id)
```

| To…                                          | Use                                                        |
| -------------------------------------------- | ---------------------------------------------------------- |
| Add a row or replace all app fields          | [`put`](#add-a-row)                                        |
| Edit only some fields                        | [`set`](#change-a-row)                                     |
| Read a single row or a page                  | [`get`](#read-rows) and [queries](#filter-search-and-page) |
| Receive the current result and later updates | [`watch`](#follow-changes)                                 |
| Remove a row                                 | [`del`](#delete-a-row)                                     |
| Commit related writes together               | [`tx`](#batch-writes) in process or in the worker          |
| Add a file to a row                          | [Files](#files)                                            |

## Add a row

```js
const { data: row } = await cero.put(me.todos, { text: 'call mum' })
// row includes id, index, createdAt, createdBy, updatedAt and updatedBy
await cero.put(me.todos, { id: 'weekly', text: 'water the plants' }) // your own id
```

A `put` over an existing id keeps its `index`, `createdAt` and `createdBy`. It replaces the
app fields, clearing omitted optional values. Cero records the time and authenticated author
of the last write in `updatedAt` and `updatedBy`. A field the schema does not declare, or a
row missing a `t.required` one, throws `INVALID` naming the field. Written through a hook's `ctx`,
it refuses the op that ran the hook.

## Change a row

```js
await cero.set(me.todos, { id: row.id, done: true }) // row from the block above
await cero.set(me.profile, { name: 'Ana' })
const { data: none } = await cero.set(me.todos, { id: 'nope' }, { upsert: false }) // null
```

`set` reads the row on this device, lays your fields over it, keeps `createdAt` and writes the
whole row. When two devices set the same row at once, the write that ends up last wins every
field, not only the ones it changed. Without an id on a collection, `set` adds a row like `put`.
With `{ upsert: false }` a miss resolves to `{ data: null }`.

### Extra data

Use explicit fields for anything you filter or index. Declare `metadata: t.json` for optional
app data. A supplied JSON value replaces the whole field. Spread the previous value to keep
other keys. A missing field in a `set` keeps its previous value.

```js
// notes: t.collection({ text: t.string, status: t.uint, metadata: t.json })
const { data: note } = await cero.put(room.notes, {
  text: 'Visit the library',
  status: 1,
  metadata: { color: 'blue' }
})
await cero.set(room.notes, {
  id: note.id,
  metadata: { ...note.metadata, pinned: true }
})
const { data: open } = await cero.get(room.notes, { status: 1 })
```

## Read rows

```js
const { data: profile } = await cero.get(me.profile) // the record, or null
const { data: one } = await cero.get(me.todos, row.id) // the row, or null
const { data, size, limit, offset, total } = await cero.get(me.todos)
```

A list comes back in the order rows were added. Through an index, it comes back ordered by the
index fields, then id; a range on the id comes back in id order and reads only the page, and
`me.local` lists in id order.

## Filter, search and page

```js
await cero.get(me.todos, { done: false, limit: 20, offset: 20 }) // second page
await cero.get(me.todos, { reverse: true, limit: 20 }) // the newest 20
await cero.get(me.todos, { search: 'milk', fields: ['text'] })
```

Use declared fields for equality filters. A `status` filter also accepts a list of numbers.
Unknown fields on a declared collection reject with `INVALID`. The same query works with `watch`.

| Key                      | Does                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `limit`                  | Maximum rows returned, or `null` in an uncapped result.                                                                              |
| `offset`                 | Skip this many matches, default `0`. Both values must be nonnegative safe integers.                                                  |
| `reverse`                | The other way round: newest first on a plain list.                                                                                   |
| `total`                  | `true` counts every match even when `limit` filled the page.                                                                         |
| `search`                 | Every word must match a string field, ignoring case and accents. Default search skips `id`, `memberId`, `createdBy` and `updatedBy`. |
| `fields`                 | The string fields `search` looks at.                                                                                                 |
| `gt`, `gte`, `lt`, `lte` | Bounds on `id`, compared as strings.                                                                                                 |

`size` is the number of rows in this page. `total` counts all matches. It can be `null` when
the page fills and the count was skipped. Pass `total: true` to count anyway. Ranges compare ids
as strings. Auto-generated ids are random. Page through insertion order with `offset` and `limit`.
Rows added or deleted between reads can move the page boundary.

## Delete a row

```js
await cero.del(me.todos, row.id)
await cero.del(me.profile) // wipes the single
```

## Follow changes

Use the same query as `get`. A watch sends the current result first, then a fresh
snapshot when local or remote writes change it.

```js
const todos = cero.watch(me.todos, { done: false })
todos.on('error', (err) => console.error(err.code))
todos.on('data', ({ data }) => console.log(data.length, 'open'))
```

Stop with `todos.destroy()`. To stop several watches together, pass
`{ signal: controller.signal }` as the third argument and call `controller.abort()`.

**Follow one row** by ID. Deleting it gives `data: null`. Use `break` to stop the loop.
Closing the handle or aborting during iteration can throw `STREAM_DESTROYED`.

```js
for await (const { data } of cero.watch(me.todos, row.id)) {
  if (!data || data.done) break
}
```

**Show only changes.** With `changes: true`, the first snapshot has `reset: true` and
lists every match as new. Skip it to react only to later updates.

```js
for await (const { reset, changes } of cero.watch(me.todos, { done: false, changes: true })) {
  if (reset) continue
  for (const { prev, next } of changes) {
    if (!next) console.log('Left the list', prev.id)
    else console.log(prev ? 'Edited' : 'Added', next.id)
  }
}
```

A slow reader gets the latest snapshot with the accumulated changes.
See [nearby devices](network.md#watch-nearby-devices) and [call participants](calls.md#follow-a-call).

## React to writes

A hook is a rule every device runs on each write to a ref, inside that write: `before` decides
what lands, `after` writes what follows from it.

```js
// rules.js, a bare-function extension: see Extensions
import { cero } from '@cero-base/cero/extensions'

// room: { messages: t.collection({ text: t.string }), seen: t.collection({ at: t.int }) }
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

Register `cero.hook` on a type ref in [extension setup](extensions.md).
Each device then runs the same rules, including on built-ins. A join is a `put` on `members`.

Returning `false` from `before` or throwing from either hook rejects the whole write
with `REFUSED`. To unregister, call the returned function or pass `{ signal }` as the third argument.

| ctx                        | Is                                                                                                                               |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `op`                       | `put`, `set` or `del`; on a collection `cero.set` arrives as `put`, or as `set` with `{ upsert: false }`; on an action, its name |
| `name`                     | the ref's name                                                                                                                   |
| `row`                      | the incoming row, `null` on a `del`                                                                                              |
| `existing`                 | the stored row, or `null`                                                                                                        |
| `id`                       | the row's id                                                                                                                     |
| `memberId`, `role`         | who wrote it, as `owner`, `admin` or `member`; on a builtin also `reader`, or `null` until the writer is a member, as on a join  |
| `device`                   | the device that wrote it, its id in `devices`                                                                                    |
| `ts`                       | the time of the write, the same on every device                                                                                  |
| `get`, `put`, `set`, `del` | read and write inside this write                                                                                                 |

**Inside a hook**, use `ctx` methods. Calling the app's `cero.` methods throws.

- `ctx.put` produces the same ID on each device and returns `{ data }`. `ctx.set` needs an ID for collections. `ctx.get` returns file IDs.
- Writes inherit the original timestamp, role and ownership rules. Check `ctx.role` before writing on join so readers can join.
- The writer runs the hook twice, for validation and storage. Use `ctx.ts` and deterministic inputs. Clocks, randomness and local state can produce different rows across devices.

### Control removals and role changes

For a removal or role change, `ctx.ranked` tells you whether the member's rank allows it.
A rule on `members` can also check your team's records.

| Return            | Effect                                                    |
| ----------------- | --------------------------------------------------------- |
| `'grant'`         | Allow a writer to override the rank check.                |
| `false`           | Reject the entire change, even if another rule grants it. |
| `true` or nothing | Keep the existing decision.                               |

A grant cannot authorize a reader, invent a role or remove or demote the last owner.

```js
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

Writes through `batch` commit together. A write through `me` commits independently.
Reads show committed data. Two `set` calls on the same row keep both edits. If both change
the same field, the later value wins. Other writers can commit during the callback.
Run [`cero.tx`](api.md#tx) in the worker or in process.

## Files

```js
const { data: file } = await cero.put(me.files, {
  data: Buffer.from('hello'),
  type: 'text/plain',
  name: 'hello.txt'
})
// file: { id, name, type, size, url }
```

The root and every handle have a `files` builtin. `data` is bytes, or a Readable in the worker
process; `type` is required, a media type such as `image/jpeg` in printable ASCII, `name`
optional. To put a file on a row, store its id in a `t.file` field, which reads back as
`{ id, type, size, url }`:

```js
// room from cero.open(me.room, { name }), bytes a Buffer of the photo
// messages: t.collection({ text: t.string, photo: t.file })
const { data: photo } = await cero.put(room.files, { data: bytes, type: 'image/jpeg' })
const { data: message } = await cero.put(room.messages, { text: 'look', photo: photo.id })
const { data: saved } = await cero.get(room.messages, message.id)
await cero.set(room.messages, { ...saved, text: 'Look again' }) // keeps the same file
await cero.set(room.messages, { id: saved.id, photo: null }) // clears the reference
```

A `t.file` accepts an id or a resolved file object. Cero stores its id. Editing a row does
not upload bytes again or modify the object you passed. Keep per-message details such as
captions in the message schema.

### File metadata

Declare extra fields on `files` once at the top level. They apply to the root and each handle.

```js
export const schema = {
  files: t.extend({ metadata: t.json }),
  room: { messages: t.collection({ photo: t.file, caption: t.string }) }
}
```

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
await cero.put(room.messages, { photo: edited, caption: 'Our ride' })
```

`set` updates the file row without uploading new bytes. The id, uploader, encryption epoch
and creation time stay the same. Omitting `metadata` preserves it, passing a value replaces
the whole JSON field and `null` clears it. A missing id is an error. An unknown id returns
`{ data: null }`. Use `get(room.files, id)` or `watch(room.files, id)` for the full row.
A photo in a message still resolves to just `{ id, type, size, url }`.

- A `url` works on this device, for this run: it changes on every start. Store the id and read
  the row again for a fresh url.
- A `t.file` field resolves only for a file in the same handle's `files`, or the root's for a root
  row: to use a file in another handle, put its bytes there. the bundled sync extensions do that for
  a `t.file` avatar. A string that is not a file id is refused: the write rejects with `REFUSED`.
- Files have no timestamps, they read `0`: order them by `index`.
- `cero.del(me.files, id)` removes the row, not the bytes. Files are `own`: only the uploader, an
  admin or an owner deletes one.
- A member removed from a handle can't read files added after the handle rotates its key. See
  [How it works](how-it-works.md).

## Handle errors

```js
try {
  await cero.put(me.todos, { text: 'buy bread' })
} catch (err) {
  if (err.code !== 'NOT_WRITABLE' && err.code !== 'REFUSED') throw err
  console.log('you cannot write here')
}
```

| Code           | When                                                                                  | Do                                                                                   |
| -------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `NOT_WRITABLE` | This device may not write here: not admitted yet, removed, or a reader.               | Show the handle read-only; `room.status` has `writable`.                             |
| `BEHIND`       | The handle is at a newer version of the app than this one.                            | Ask for the update; `room.status` has `behind`. Reads go on.                         |
| `UNSUPPORTED`  | The write names something held back with `t.later` that the handle has not turned on. | Leave it out; `cero.supports` says when it is on.                                    |
| `REFUSED`      | Your role, `own`, or a `before` hook said no.                                         | Say the write is not allowed. `err.message` starts with the code: don't show it raw. |
| `INVALID`      | An unknown field, a missing required one, or a bad value.                             | Fix the call.                                                                        |
| `UNKNOWN`      | `cero.open(ref, { id })` with an id not in your list.                                 | Read the list again.                                                                 |

[Errors](errors.md) lists every code.

## Next

- [Sharing](handles.md) to put these rows in a handle other people see.
- [Extensions](extensions.md) to register hooks and reuse your own functions.
- [API reference](api.md) for every signature and option.
