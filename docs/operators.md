# Operators

[Docs](README.md) · Previous: [Apps](apps.md) · Next: [Extensions](extensions.md)

An **operator** is a function that runs in the [worker](apps.md) when the UI calls it by name.
Picture a button that changes your avatar, as in the [chat example](../example/chat-backend/operators.js).
The UI sends the file once. The worker saves the file and updates your profile together, then
returns the new profile. It takes one request, and the UI bundle never holds the code. For a
single write, call `cero.put` or `cero.set` directly.

## Write the function

The chat [schema](../example/chat-backend/schema.js) declares `profile.avatar` as `t.file`.
Create a module next to the build script and export a map named `operators`.

```js
// operators.js
import { cero } from '@cero-base/cero/extensions'

export const operators = {
  async upload(me, file) {
    await cero.tx(me, async (batch) => {
      const { data } = await cero.put(batch.files, file)
      await cero.set(batch.profile, { avatar: data.id })
    })
    return cero.get(me.profile)
  }
}
```

The first argument is `me` or an open handle such as `room`. Pass plain data or bytes after it.
Return data the UI can read, or a new handle you opened for the caller, who then closes it with
`cero.close`. Returning `me`, or the handle you were given, rejects with `INVALID`.

`cero.tx` groups writes within **one** `me` or handle so they land together. If it fails, no rows
change. Reads inside it see only committed rows, so read the result afterwards. File bytes and
outside effects, such as a network request, are not undone.

## Register a module

Name your module in the build, and the generated worker loads it for you.

```js
// build.js
import { build } from '@cero-base/cero/build'
import { schema } from './schema.js'

await build('./spec', schema, {
  extensions: '../extensions.js',
  operators: '../operators.js'
})
```

Paths are relative to `spec/`. Leave out `extensions` to keep the bundled defaults. Only functions
in the `operators` map become callable. Other exports stay private.

```js
// worker.js
import { serve } from './spec/worker.js'

const server = await serve(ipc, { storage: './data' })
```

```js
// ui.js
import { cero, operators } from './spec/client.js'

const me = await cero(ipc)
const { data } = await operators.upload(me, { name: 'avatar.png', type: 'image/png', data: bytes })
console.log(data.avatar.id)
```

If the function throws, the UI call rejects. The worker sends the error's message and stack to
the UI, so treat them as private. See [Errors](errors.md) for safe ways to show a failure.

A Node.js app runs the same operator in process.

```js
import { cero } from '@cero-base/cero'
import { spec, operators } from './spec/index.js'

const me = await cero('./data', spec)
const { data } = await operators.upload(me, file)
```

## Pass functions directly

For tests, or a worker that supplies its own dependencies, pass the map itself at build and
startup. Each store keeps its own functions.

```js
// At build time
await build('./spec', schema, { extensions, operators })

// At startup, use one of these
const server = await serve(ipc, { storage, extensions, operators })
const me = await cero(dir, spec, { extensions, operators })
```

The UI import stays the same. Keep app functions out of its bundle. When the app picks a spec at
runtime, `operatorsOf(spec)` from `@cero-base/cero/extensions` creates the same bindings.

## When to rebuild

Use simple names like `upload` or `publish`: a letter, then letters, digits or underscores.
`then`, `prototype` and `Object.prototype` methods are reserved. A name like `get` is fine,
because `operators.get` and `cero.get` are separate.

Rebuild when the list changes, and ship the matching UI and worker together. A missing or
extra function at startup, or a client built from another list, rejects with `INVALID`. Only
the names are checked. Keep arguments and return values in step yourself.

## When every device must enforce a rule

An operator runs only when your app calls it. Other devices, running other code, can write the
same data without it. For a rule every device must enforce, use a [hook](data.md#react-to-writes)
or an [action](extensions.md#give-an-action-its-handler). A helper that only formats data can stay
a plain JavaScript function.

## Next

- [Extensions](extensions.md) for fields and behavior on every device.
- [Apps](apps.md) to connect a UI and a worker.
