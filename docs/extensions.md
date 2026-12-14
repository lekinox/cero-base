# Extensions

[Docs](README.md) · Previous: [Operators](operators.md) · Next: [Calls](calls.md)

Use an extension for behavior every device needs, such as enforcing a rule or updating
a second row when a message arrives. For app workflows that call several verbs, start
with [operators](operators.md). Register both together using
`build('./spec', schema, { extensions: '../extensions.js', operators: '../operators.js' })`.
You can also pass `{ extensions, operators }` directly at build and startup.

[Register a module](#name-them-in-the-build) · [Use an inline array](#use-an-inline-list) · [Built-in sync rules](#the-two-that-ship) · [Actions](#give-an-action-its-handler)

## Write an extension

An extension is an object. Include only the parts you need.

| Field          | When Cero uses it                                                                                           |
| -------------- | ----------------------------------------------------------------------------------------------------------- |
| `schema`       | At build time. Declare additional refs or return them from a function that receives the app's handle types. |
| `setup(me)`    | Once when the identity opens. Register rules for the root or a handle type here.                            |
| `open(handle)` | Each time a handle opens. Use it for work specific to that open handle.                                     |

This example records the time each member last wrote a message.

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

The schema nests by handle type like the app's, so `room.seen` joins the app's own refs on `room`.
A hook on the type ref `me.room.messages` reaches every handle of the type, created, joined or
reopened, before it opens. The rules every hook follows are in
[React to writes](data.md#react-to-writes).

`setup(me)` runs before the root opens, so its hooks see every write. An operator called inside
it waits for the open, so `setup` may read and write, on a fresh identity too. `setup` may be
async, a function it returns runs on close, and a throw makes `cero()` reject.

`open(handle)` runs once per live handle. Concurrent opens wait for the same setup.
Both `setup` and `open` can be async. Return a cleanup function or a resource with
`close()`. Cero awaits cleanup when the context closes. If a hook fails during setup,
the open rejects and Cero releases the resources the other extensions returned.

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

The path is relative to the spec directory. The build reads the module's `extensions`
export. Both `cero('./data', spec)` and the generated worker import that list automatically.
The generated UI client never imports it. A bare function is shorthand for `{ setup }`.

Give each named extension a unique name. The build rejects conflicting ref kinds and
incompatible field declarations with `INVALID`. An app can still override the bundled
profile defaults. Use `sync('profile', { fields })` to customize what gets mirrored.

### Use an inline list

Both forms are supported. The module path above lets the spec import the functions automatically.
Use an inline list to supply the functions yourself, for example when a test injects a mock.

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

A nonempty inline list contributes its schema at build time. Its functions live in the app, so
`spec.extensions` is `null` and omitting the list at startup gives `INVALID`. For a worker,
import `serve` from `./spec/worker.js` and pass the same list.

```js
import { serve } from './spec/worker.js'
import { extensions } from './extensions.js'

const server = await serve(ipc, { storage, extensions })
```

The UI never registers extensions.

Omit `extensions` for the two default extensions. Supply `[]` at build time to disable them
without repeating the empty list at startup. An explicit list replaces the defaults.
Use `[...bundled, seen]` to keep the defaults and add `seen`.

## The two that ship

| Extension         | Does                                                                                                                                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sync('profile')` | Declares `profile: t.single({ name, avatar })` and copies it onto your row in `members` of every handle you are in, on open and on every change; a change reaches the handles closed on this device in the background. |
| `sync('handles')` | Copies a handle's own `profile` onto its row in your `handles` list, so a handle list shows names without opening the handles.                                                                                         |

Both run when the build names no extensions, and neither writes when the row already matches.
Drop one by naming a list without it, or both with `[]`.

Two more ship for an app to name, never in the default list. `pulse(key)` brings the handles
closed on a device up to date as other devices write in them, through a service you run, see
[Network](network.md#bring-closed-handles-up-to-date). `calls()` puts calls in every handle type,
or the ones `calls({ types })` names, see [Calls](calls.md).

```js
// extensions.js
import { sync, t } from '@cero-base/cero/extensions'

export const extensions = [
  sync('profile', { fields: { avatar: t.string, bio: t.string } }),
  sync('handles')
]
```

`fields` replaces the default `{ avatar: t.string }` and lands on both `profile` and `members`. A
`profile` you declare yourself replaces the extension's. Only `name` and `fields` are copied into
the handles; any other field stays on `me.profile`, on your devices only:

```js
// name and avatar reach every handle you are in; phone stays yours
profile: t.single({ name: t.string, avatar: t.string, phone: t.string })
```

A copied field holds a plain value or a file. A `t.file` avatar,
`sync('profile', { fields: { avatar: t.file } })`, is copied with its file into each handle, where every
member reads it. A reader adds no file to a handle: her name is copied there, her file is not.

`sync('handles')` needs the handle type to declare `profile: t.single({ name: t.string })`, and any other
field of it must exist on `handles`, as `avatar` does by default. A `t.file` avatar,
`sync('handles', { fields: { avatar: t.file } })`, is copied with its file into your list, and reads
with the handle closed. `cero.open(me.room, { name })` writes the name into that profile.

## Give an action its handler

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

An action's `after` hook is what it does, on every device, with `row` as the payload. It follows
every hook rule: read and write through ctx only, and a throw, or a `before` that returns `false`,
refuses the call. Its writes through ctx are the caller's own: an action cannot do what its caller
may not, such as raise a role. Calling an action with no `after` hook throws `INVALID`, and a
device without the hook reports the action to `onerror`. In a handle type, register on the type
ref, `cero.hook(me.room.archive, { after: fn })`, and call it on a handle, `cero.call(room.archive, data)`.

## Add to an app that shipped

An extension's `t.extend` fields go ahead of the fields already added to that builtin, so adding
one to a shipped app can reorder them and break stored rows, see
[Change a schema that shipped](schema.md#change-a-schema-that-shipped). Give the extension its
own collection instead, as `seen` does: `schema: { room: { seen: t.collection({ at: t.int }) } }`.

## Next

- [How it works](how-it-works.md) for what a hook sees offline and on conflict.
- [Apps](apps.md) for which process runs what.
- [API reference](api.md) for every operator and option.
