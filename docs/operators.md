# Operators

[Docs](README.md) · Previous: [Apps](apps.md) · Next: [Extensions](extensions.md)

An operator is a function your app calls by name. Use one when a button needs several
steps in the worker. For a single write, call `cero.put` or `cero.set` directly.

The [chat example](../example/chat-backend/operators.js) lets someone change their avatar.
The UI sends the file once. The worker writes the file record and the profile change
together, then returns the updated profile.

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

The first argument is `me` or an open handle such as `room`. Pass ordinary data or bytes
after it. Return data the UI can read, or a handle you opened for the caller. The caller
owns that handle and closes it with `cero.close`. Keep the original context in the caller.

Use `cero.tx` to group writes to **one context**. A failed transaction leaves the rows
unchanged. Read the result after the transaction because reads inside it see committed
rows. File bytes and external effects such as a network request are outside that guarantee.

## Register a module

```js
// build.js
import { build } from '@cero-base/cero/build'
import { schema } from './schema.js'

await build('./spec', schema, {
  extensions: '../extensions.js',
  operators: '../operators.js'
})
```

Paths are relative to `spec/`. Omit `extensions` to use the bundled defaults.
The build reads the names. The generated worker loads the implementations automatically.
Only functions listed in `operators` become callable. Other exports stay private.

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

One UI request runs the whole function. Errors reject the call. The worker sends the
error message and stack to the UI, so handle them as private information. See
[Errors](errors.md) for safe ways to display failures.

A Node.js app can run the same operator in process.

```js
import { cero } from '@cero-base/cero'
import { spec, operators } from './spec/index.js'

const me = await cero('./data', spec)
const { data } = await operators.upload(me, file)
```

## Pass functions directly

For tests or a worker that supplies its own dependencies, pass the map itself at build
time and again at startup. Each store keeps its own functions.

```js
// At build time
await build('./spec', schema, { extensions, operators })

// At startup, use one of these
const server = await serve(ipc, { storage, extensions, operators })
const me = await cero(dir, spec, { extensions, operators })
```

The generated UI import is the same either way. Keep app functions out of the UI bundle.
For a dynamically selected spec, `operatorsOf(spec)` from `@cero-base/cero/extensions`
creates the same bindings.

## When to rebuild

Use simple names like `upload` or `publish`. Start with a letter and use letters, digits
or underscores. Reserved names include `then`, `prototype` and methods on `Object.prototype`.
A name like `get` is safe because `operators.get` and `cero.get` are separate.

Rebuild when the list changes and ship the matching UI and worker together. A missing
or extra function at startup or a mismatched client signature rejects with `INVALID`.
Names affect the UI signature only. You still need to coordinate changes to arguments
and return values between your UI and worker.

## When every device must enforce a rule

An operator runs when your app calls it. A peer can write through other code paths.
Use [hooks](data.md#react-to-writes) or [actions](extensions.md#give-an-action-its-handler)
for rules every peer must enforce. A helper that only formats data can stay a plain
JavaScript function.

## Next

- [Extensions](extensions.md) explains how to add fields and behavior to every device.
- [Apps](apps.md) shows how to connect a UI and a worker.
