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

```js
const ac = new AbortController()
cero.watch(me.todos, { done: false }, { signal: ac.signal }).on('data', ({ data }) => {
  console.log(data.length, 'open')
})
```

The stream sends the result at once and after every change, local or remote; a slow reader
gets only the newest. It ends when the signal aborts or the handle closes, and a
`for await` loop then throws an error with the code `STREAM_DESTROYED`, so `break` out to stop.

```js
for await (const { data } of cero.watch(me.todos, row.id)) {
  if (data?.done) break // one row followed by id: data is the row, or null once deleted
}
```

`changes: true` in the query adds `changes`, the `{ prev, next }` rows that changed since the item
before, and `reset`, true on the first item, whose changes list every row with `prev: null`. A
slow reader gets fewer items, never fewer changes, and a row that leaves the query shows up with
`next: null`.

```js
for await (const { changes } of cero.watch(me.todos, { changes: true })) {
  for (const { prev, next } of changes) console.log(prev ? (next ? 'changed' : 'gone') : 'new')
}
```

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

When `before` returns `false` or either hook throws, no device stores the write and the writer's
call rejects with `REFUSED`. Register hooks in an extension's `setup`, on type refs like
`me.room.messages`: every handle of the type has them before it opens, so every device runs the same
rules on every write ([Extensions](extensions.md)). Both return a function that removes the hook
and take `{ signal }` as a third argument. Hooks fire on the builtins too, such as
`me.room.members`, where a join is a `put`.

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

The `cero.` operators throw inside a hook: use the ones on ctx. `ctx.put` mints the same id on
every device and resolves `{ data }`, the row it stored, `ctx.set` needs an id on a collection, and `ctx.get` returns `t.file` fields as bare
ids. A row written through ctx carries the time of the write that ran the hook. A write through ctx is judged as the writer's own, rank and `own` included, and one they may
not make refuses the whole write: a hook that writes on every join checks `ctx.role` first, or a
reader's join is refused. A hook reads only ctx, never a clock, random numbers or local state, or
devices store different rows; the writing device runs it twice, to check the write and to store it.

### Who may remove a member, or change her rank

By default the rank decides: a writer removes or re-ranks only someone she outranks, and an owner is
above all. An app whose own records say who may act (a team list, an admin chosen by role) decides
in a rule on `members` instead: on a `del`, or a `set` that changes `role`, `ctx.ranked` says
whether rank alone allows it. Return `'grant'` to allow it anyway, or `false` to refuse it. A bare
`true` grants nothing, since every rule returns it for "no objection", and one rule refusing wins
over another granting. It is decided before anything moves, so a refused removal leaves the member,
her devices and her seat as they were. A grant counts only for a member who writes, never a reader,
and a rank must be one cero names. The last owner is never removed nor demoted, whatever a rule
grants.

```js
cero.hook(me.room.members, {
  before: async ({ op, row, existing, ranked, memberId, get }) => {
    if (op !== 'del' && row?.role === existing?.role) return // a name, a profile: not this rule's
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
