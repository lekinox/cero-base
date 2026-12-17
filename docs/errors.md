# Errors

[Docs](README.md) · Previous: [API reference](api.md) · Next: [Core primitives](core.md)

Just hit an error? Look up its `err.code` in [Codes](#codes) for what it means and what to do.
Handle each kind of failure here:

| What happened                      | Where to handle it                                  |
| ---------------------------------- | --------------------------------------------------- |
| A call failed                      | Catch it at the call and [match the code](#codes).  |
| The worker or app could not start  | Catch `serve` or `cero` and show a recovery screen. |
| Something failed in the background | Register [`onerror`](#background-errors).           |
| You want a record of recent events | Use [`onlog` or in-memory logs](#structured-logs).  |

## Match on the code

Decide what to do from `err.code`, never from the message.

```js
try {
  await cero.put(room.messages, { text })
} catch (err) {
  if (err.code === 'NOT_WRITABLE') showReadOnly()
  else throw err
}
```

Here `showReadOnly` is yours. Show the user a fixed message and keep error details inside the app.

- In process, `CeroError.isCeroError(err)` from `@cero-base/core/errors` also tells you an error is Cero's. Other errors can come from storage or networking.
- In a UI, you get an `Error` with the worker's `message` and, when available, its `stack`. It also carries `level` and any `code`, `rule`, `reason` and `fatal`. A stack or message can contain a path, a key or a recovery phrase, so keep them in trusted app code.

`INVALID` can carry an `err.rule`. With `phrase`, the recovery phrase is not valid. With
`last-owner`, another member must become an owner before this owner can leave. Show a fixed hint
for each rule, and keep private details out of notifications.

## Codes

| Code               | What happened                                                             | What to do                                                                            |
| ------------------ | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `REQUIRED`         | A required input is missing, such as `storage` or the spec.               | Pass the missing value.                                                               |
| `INVALID`          | An argument, schema field or operation failed a check.                    | See [invalid inputs](#invalid-inputs).                                                |
| `CLOSED`           | The handle or `me` closed before the call finished.                       | Open it again. A pending join resumes.                                                |
| `CHANNEL_MISMATCH` | The data directory belongs to a different `channel`.                      | Use the original channel or another directory.                                        |
| `NOT_READY`        | A Core primitive is still opening.                                        | Await its `ready()` first.                                                            |
| `CONFLICT`         | This device's history split in two, often from a copied directory.        | Stop using the copy. [Link a device](identity.md#link-a-device) in a fresh directory. |
| `DESTROYED`        | A Core network topic was used after it ended.                             | Join the topic again.                                                                 |
| `UNKNOWN`          | A ref, action, handle, request or invite recipient was not found.         | Check the built spec, or refresh the list.                                            |
| `NOT_WRITABLE`     | This device is read-only, was removed or is still joining.                | Show the room as read-only.                                                           |
| `TIMEOUT`          | Something took longer than expected.                                      | Check [what keeps going](#timeouts) before you retry.                                 |
| `BEHIND`           | The room or root uses a newer version of the app.                         | Update the app. Reads still work.                                                     |
| `UNSUPPORTED`      | A write uses a feature this room has not turned on yet.                   | Check `cero.supports` first.                                                          |
| `INVALID_INVITE`   | The invite cannot be read.                                                | Copy the whole invite, or ask for a new one.                                          |
| `EXPIRED`          | The invite ran out of time.                                               | Ask for a new invite.                                                                 |
| `DENIED`           | The join was declined, the invite is unusable or a permission is missing. | Check `err.reason` and permissions before retrying.                                   |
| `CANCELLED`        | The join was cancelled.                                                   | Ask for a new invite to join again.                                                   |
| `REFUSED`          | A rule rejected a write, and its whole batch with it.                     | Check `err.rule`. See [Writing](#writing).                                            |
| `NETWORK_ERROR`    | Cero could not send a join request, and that attempt ended.               | Retry `cero.open` once you are back online.                                           |
| `UNKNOWN_EPOCH`    | This device lacks the key for some data.                                  | Nothing: Cero handles it. A removed member can see it in `onerror`.                   |

### Invalid inputs

- **Setup.** Check the phrase. A directory that already holds an identity refuses another phrase
  or invite. The spec and extensions must match those used at
  [build time](extensions.md#name-them-in-the-build).
- **Data.** Check required and undeclared fields. Use `set` on a
  [single](schema.md#singles-and-collections). Give each action an `after` hook. In `tx`, take
  the batch argument, and call `rotate` outside it.
- **Rooms and devices.** Open a room with exactly [one selector](handles.md#open-a-handle). Call
  `suspend` and `resume` on `me`, and `leave` on a room. The last device cannot be erased, and
  the last owner cannot leave.
- **Invites.** Check the role, reuse and recipient rules for [ordinary](handles.md#invite-someone)
  and [directed invites](handles.md#invite-someone-you-know).

### Timeouts

A `TIMEOUT` does not always mean the work stopped.

- **Joining with an invite.** After 30 seconds the call rejects, but the request goes on. Watch
  the room list to see when you are let in.
- **First open by id on this device.** Retry when a member's device is online.
- **Linking or recovering.** Reopen the same directory when another of your devices is
  reachable. A failed `switch` keeps the previous identity.
- **Copying a profile or handle file.** After 30 seconds, `onerror` gets the timeout and Cero
  tries the copy again.
- **Closing.** When a step takes 10 seconds, `onerror` gets a `TIMEOUT` naming the step, such as
  `closing the network timed out`. The close keeps waiting.

## Joining

When a join fails, show a plain message for each code.

```js
import { cero } from './spec/client.js'

// in the UI: me from cero(ipc), invite pasted by the user, toast is yours
try {
  return await cero.open(me.room, { invite })
} catch (err) {
  if (err.code === 'INVALID_INVITE') toast('That is not an invite')
  else if (err.code === 'EXPIRED') toast('This invite has expired, ask for a new one')
  else if (err.code === 'DENIED') toast('You were not let in')
  else if (err.code === 'TIMEOUT')
    toast('Waiting for a member to let you in') // it goes on
  else if (err.code === 'NETWORK_ERROR') toast('Could not send the join, try again')
  else throw err
}
```

A timed-out join can still succeed. Watch `me.room` for its row with
`status === cero.STATUS.IN`. On `DENIED`, `err.reason` can be `'revoked'`, `'spent'`,
`'removed'`, `'denied'` or the reason given by the person who declined.

## Writing

A write fails with `NOT_WRITABLE` when this device cannot write, or `REFUSED` when a rule says
no. With `REFUSED`, `err.rule` names the rule: a permission (`write`, `assign`, `remove`),
ownership (`own`), a hook (`hook`), a file (`file`) or a built-in rule such as `invite`,
`rotate`, `member`, `device` or `request`.

```js
// room from cero.open, text from your form, readOnly and toast are yours
try {
  await cero.put(room.messages, { text })
} catch (err) {
  if (err.code === 'NOT_WRITABLE') return readOnly() // a reader, or removed
  if (err.code === 'REFUSED') return toast('Not allowed here')
  throw err
}
```

## Structured logs

Logs record what Cero did, for a diagnostics screen or a bug report. You decide where they go and
how long they stay. In the worker or in process, `onlog` receives each event as it happens, and
`logs` keeps recent events in memory. Both are off by default.

```js
import { serve, LOGS } from './spec/worker.js'

const server = await serve(ipc, {
  storage,
  logs: 100,
  onlog(entry) {
    if (entry.level === LOGS.CRITICAL) alertOperator(entry)
    else logger.write(entry)
  }
})
```

Each event has `createdAt` in Unix milliseconds, `level` and `event`. A failure also has a Cero
`code`, or `UNKNOWN`. If your `onlog` throws or rejects, the operation still completes.

| Level                | Meaning                                                               |
| -------------------- | --------------------------------------------------------------------- |
| `cero.LOGS.INFO`     | The context opened, closed, suspended or resumed.                     |
| `cero.LOGS.WARN`     | An expected rejection, such as invalid input, a refusal or a timeout. |
| `cero.LOGS.ERROR`    | An unexpected failure that did not report itself as fatal.            |
| `cero.LOGS.CRITICAL` | The error has `fatal: true` or an explicit critical level.            |

The event names are `open`, `close`, `suspend`, `resume`, `startup`, `write` and `background`.
The default console output and `onlog` leave out messages, stacks, reasons, row contents, ids,
paths and credentials. Nothing is saved unless your app saves it.

```js
import { cero } from './spec/client.js'

const me = await cero(ipc)
const { data } = await cero.get(me.logs, { level: cero.LOGS.ERROR, reverse: true, limit: 20 })
const stream = cero.watch(me.logs, { level: cero.LOGS.CRITICAL })
stream.on('data', ({ data }) => renderDiagnostics(data))
stream.on('error', () => showDiagnosticsUnavailable())
// On leaving this screen
stream.destroy()
```

`me.logs` is read-only and belongs to this running identity. Each row adds a temporary `id`.
History starts empty on each launch and is never stored or synced. The UI reads the worker's
history. With `logs: 0`, reads return an empty page. To capture a boot that failed before there
is a `me` to read, use `onlog`.

## Background errors

Failures in background work, such as syncing, linking devices and mirroring, go to `onerror`.
In process, `onerror` receives the original error. With a worker, the worker sends errors to the connected UIs and uses its own
`onerror` when no UI is listening. An unexpected failure in a handler can also reject the call
that triggered it.

```js
import { cero } from './spec/client.js'

async function openChat(ipc) {
  try {
    const state = await cero.peek(ipc)
    if (state === null) return showSetup(ipc)
    return await cero(ipc, {
      onerror(err) {
        if (err.level === cero.LOGS.CRITICAL) showRecovery()
        else if (err.code === 'TIMEOUT') showConnectionWarning()
      }
    })
  } catch {
    showRecovery()
  }
}
```

Your app owns recovery. A worker that fails to start, a locked store or a broken pipe can each
stop the first connection. Treat any failed open as a startup failure, even when the error has no
level. Only a successful `peek` that returns `null` means the store is new. Offer a retry or a
restart. Never create another identity or delete the store.

`cero.close(me)` rejects when a step fails, but only after every step has run, so the storage
lock is always released.

## Next

- [API reference](api.md): which call throws what.
- [Core primitives](core.md): where most of these codes start.
- [Apps](apps.md): the worker and the UI, where errors cross.
