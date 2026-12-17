# Extensions

[Docs](README.md) · Previous: [Operators](operators.md) · Next: [Calls](calls.md)

An **extension** adds behavior that every device runs. Use one to enforce a rule or to update a
second row when a message arrives. For a workflow your UI starts, use an [operator](operators.md).
Extensions run in the worker or in process, never in the UI. Register both in the build:
`build('./spec', schema, { extensions: '../extensions.js', operators: '../operators.js' })`.

[Register a module](#name-them-in-the-build) · [Use an inline array](#use-an-inline-list) · [Built-in sync rules](#the-two-that-ship) · [Actions](#give-an-action-its-handler)

## Write an extension

An extension is a plain object. Include only the parts you need.

| Field          | When Cero uses it                                                 |
| -------------- | ----------------------------------------------------------------- |
| `schema`       | At build time, to add refs. A function receives the handle types. |
| `setup(me)`    | Once, when the identity opens. Register rules here.               |
| `open(handle)` | Each time a handle opens, for work on that handle.                |

This example records when each member last wrote a message.

```js
// seen.js
import { cero, t } from '@cero-base/cero/extensions'

export const seen = {
  schema: { room: { seen: t.collection({ at: t.int }) } },
  setup: (me) =>
    cero.hook(me.room.messages, {
      after: ({ op, row, memberId, put }) => {
        if (op === 'del') return // row is null on a delete
        return put(me.room.seen, { id: memberId, at: row.updatedAt })
      }
    })
}
```

The `schema` nests by handle type, like your app's, so `room.seen` becomes one more ref on every
room. A **hook** is a rule every device runs inside each write to a ref. A hook on the type ref
`me.room.messages` covers every room before it opens, whether you created, joined or reopened it.
[React to writes](data.md#react-to-writes) lists the rules every hook follows.

`setup(me)` runs before the root opens, so its hooks see every write. A read or write inside
`setup` waits for the open, so `setup` can read and write, even on a fresh identity. If `setup` throws,
`cero()` rejects.

`open(handle)` runs once per open handle, and concurrent opens of a handle wait for the same run.
Both `setup` and `open` can be async. Either can return a cleanup function or a resource with
`close()`, and Cero awaits it on close. If one extension fails, the open rejects and Cero cleans
up what the other extensions returned.

```js
// typing.js
import { cero } from '@cero-base/cero/extensions'

export const typing = {
  open(room) {
    const stream = cero.watch(room.messages)
    stream.on('data', ({ data }) => console.log(room.id, data.length))
    return () => stream.destroy()
  }
}
```

## Name them in the build

Collect your extensions in one module and name it in the build.

```js
// extensions.js
import { bundled } from '@cero-base/cero/extensions'
import { seen } from './seen.js'

export const extensions = [...bundled, seen]
```

```js
// build.js
import { build } from '@cero-base/cero/build'
import { schema } from './schema.js'

await build('./spec', schema, { extensions: '../extensions.js' })
```

The path is relative to the spec directory, and the module must export `extensions`. Both
`cero('./data', spec)` and the generated worker then import the list for you. A bare function in
the list is short for `{ setup }`.

Give each named extension a unique name. Clashing declarations of a ref or a field fail the build
with `INVALID`. Your app can still override the bundled profile defaults. Use
`sync('profile', { fields })` to choose what gets copied.

### Use an inline list

To supply the functions yourself, for example when a test injects a mock, pass the array itself.

```js
// build.js
import { extensions } from './extensions.js'
await build('./spec', schema, { extensions })
```

```js
// app.js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'
import { extensions } from './extensions.js'

const me = await cero('./data', spec, { extensions })
```

A nonempty inline list adds its schema at build time, but its functions stay in your app. So
`spec.extensions` is `null`, and starting without the list gives `INVALID`. For a worker, pass the
same list to `serve` from `./spec/worker.js`.

```js
import { serve } from './spec/worker.js'
import { extensions } from './extensions.js'

const server = await serve(ipc, { storage, extensions })
```

Leave out `extensions` to get the two default extensions. Pass `[]` at build time to turn them
off, with no need to repeat it at startup. Any explicit list replaces the defaults, so write
`[...bundled, seen]` to keep them and add `seen`.

## The two that ship

Two extensions ship on by default.

| Extension         | Does                                                           |
| ----------------- | -------------------------------------------------------------- |
| `sync('profile')` | Copies your `profile` onto your row in each handle's `members` |
| `sync('handles')` | Copies each handle's `profile` onto its row in your `handles`  |

`sync('profile')` declares `profile: t.single({ name, avatar })`. It copies when a handle opens
and on every change. Changes also reach handles closed on this device. `sync('handles')` lets a
list of handles show names without opening them. Neither writes when the row already matches.
Drop one by naming a list without it.

Two more ship off by default. `pulse(key)` brings handles that are closed on a device up to date
as other devices write in them, through a service you run: see
[Network](network.md#bring-closed-handles-up-to-date). `calls()` adds calls to every handle type,
or to the types `calls({ types })` names: see [Calls](calls.md).

```js
// extensions.js
import { sync, t } from '@cero-base/cero/extensions'

export const extensions = [
  sync('profile', { fields: { avatar: t.string, bio: t.string } }),
  sync('handles')
]
```

`fields` replaces the default `{ avatar: t.string }` and is added to both `profile` and `members`.
A `profile` you declare yourself replaces the extension's. Only `name` and the `fields` are copied
into handles. Any other field stays on `me.profile`, on your own devices only:

```js
// name and avatar reach every handle you are in; phone stays yours
profile: t.single({ name: t.string, avatar: t.string, phone: t.string })
```

A copied field holds a plain value or a file. With a `t.file` avatar,
`sync('profile', { fields: { avatar: t.file } })`, the file itself is copied into each handle, so
every member can read it. A reader, a member who cannot write, gets her name copied but not her
file.

`sync('handles')` needs the handle type to declare `profile: t.single({ name: t.string })`. Any
other field on that profile must exist on `handles`, as `avatar` does by default. With a `t.file`
avatar, `sync('handles', { fields: { avatar: t.file } })`, the file is copied into your list, so
you can show it while the handle is closed. `cero.open(me.room, { name })` writes the name into
that profile.

## Give an action its handler

An [action](schema.md#declare-an-action) is a command every device carries out the same way.
Its `after` hook is what it does.

```js
// archive.js
import { cero, t } from '@cero-base/cero/extensions'

export const archive = {
  schema: { archive: t.action({ until: t.int }) },
  setup: (me) =>
    cero.hook(me.archive, {
      after: async ({ row, get, del }) => {
        const { data } = await get(me.todos)
        const old = data.filter((todo) => todo.done && todo.updatedAt < row.until)
        for (const todo of old) await del(me.todos, todo.id)
      }
    })
}
```

```js
await cero.call(me.archive, { until: Date.now() })
```

On every device, `row` holds what you passed to `cero.call`. The hook follows every hook rule.
Read and write only through the hook's own `get`, `put`, `set` and `del`. A throw, or a `before`
that returns `false`, refuses the call. The hook's writes count as the caller's, so an action
cannot do what its caller may not, such as raise a role.

Calling an action with no `after` hook throws `INVALID`. A device without the hook reports the
action to `onerror`. In a handle type, register on the type ref,
`cero.hook(me.room.archive, { after: fn })`, and call it on an open handle,
`cero.call(room.archive, data)`.

## Add to an app that shipped

Once your app has shipped, give new extension data its own collection, as `seen` does:
`schema: { room: { seen: t.collection({ at: t.int }) } }`. An extension's `t.extend` fields go
ahead of the fields already added to that builtin. Adding one later can reorder them and break
stored rows: see [Change a schema that shipped](schema.md#change-a-schema-that-shipped).

## Next

- [How it works](how-it-works.md) for what a hook sees offline and on conflict.
- [Apps](apps.md) for which process runs what.
- [API reference](api.md) for every operator and option.
