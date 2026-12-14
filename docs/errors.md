# Errors

[Docs](README.md) · Previous: [API reference](api.md) · Next: [Core primitives](core.md)

| What happened                      | Where to handle it                                                                  |
| ---------------------------------- | ----------------------------------------------------------------------------------- |
| An operation failed                | Catch the rejection at the call site and [match the code](#codes).                  |
| The worker or app could not start  | Catch `serve` or `cero` and show a recovery screen. The app owns restart and retry. |
| A background task failed           | Register [`onerror`](#background-errors).                                           |
| You need a record of recent events | Use [`onlog` or opt-in in-memory logs](#structured-logs).                           |

```js
try {
  await cero.put(room.messages, { text })
} catch (err) {
  if (err.code === 'NOT_WRITABLE') showReadOnly()
  else throw err
}
```

Here `showReadOnly` is your UI's response. Use a fixed message for the user and
keep private error details within the app.

## Match on the code

- Use `err.code` to decide what the app can do. In process, `CeroError.isCeroError(err)` from `@cero-base/core/errors` also identifies Cero errors. Platform errors can come from storage or networking.
- Over IPC, the UI receives an `Error` with the worker's `message` and `stack` when available. It also gets `level` and any `code`, `rule`, `reason` and `fatal`. A refused write keeps `err.rule` and a denied join keeps `err.reason`. Keep these details in trusted app code. A stack or message can contain a path, a key or a phrase.

For `INVALID`, check `err.rule` when present. A `phrase` error means the recovery
phrase failed validation. A `last-owner` error means another member must become an
owner before this owner can leave. Show a fixed hint for each rule and keep private
details out of notifications.

## Codes

| Code               | What happened                                                                                         | What to do                                                                               |
| ------------------ | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `REQUIRED`         | A required input is missing, such as the directory, spec, worker storage or credentials for `switch`. | Provide the missing value.                                                               |
| `INVALID`          | An argument, schema field or operation failed validation.                                             | Check the [call and its inputs](#invalid-inputs).                                        |
| `CLOSED`           | The context closed before the operation completed.                                                    | Reopen it. Pending joins can resume.                                                     |
| `CHANNEL_MISMATCH` | The store was opened with a different channel.                                                        | Use the original channel or another directory.                                           |
| `NOT_READY`        | A Core resource is still opening.                                                                     | Await `ready()` first.                                                                   |
| `CONFLICT`         | A core forked, often because a data directory was copied to another device.                           | Stop using the copy and [link a device](identity.md#link-a-device) in a fresh directory. |
| `DESTROYED`        | A Core discovery session has ended.                                                                   | Join the topic again.                                                                    |
| `UNKNOWN`          | A ref, action, handle, request or invite recipient could not be found.                                | Check the built spec or refresh the relevant list.                                       |
| `NOT_WRITABLE`     | This device is a reader, has been removed or is still joining.                                        | Show the room as read-only.                                                              |
| `TIMEOUT`          | An operation is taking longer than expected.                                                          | Check [what continues in the background](#timeouts) before retrying.                     |
| `BEHIND`           | The room or root is using a newer contract.                                                           | Check `status.behind` and update the app. Reads still work.                              |
| `UNSUPPORTED`      | A feature is unavailable or the client tried to open a nested handle.                                 | Check `cero.supports` and open handles from `me`.                                        |
| `INVALID_INVITE`   | The invite cannot be decoded.                                                                         | Copy the full invite or request a new one.                                               |
| `EXPIRED`          | The invite reached its time limit.                                                                    | Request a new invite.                                                                    |
| `DENIED`           | The join was declined, the invite is unusable or a permission is missing.                             | Check `err.reason` and permissions before retrying.                                      |
| `CANCELLED`        | The join was cancelled.                                                                               | Request a fresh invite to join again.                                                    |
| `REFUSED`          | A rule rejected a write and its whole batch.                                                          | Inspect `err.rule` and [handle the refusal](#writing).                                   |
| `NETWORK_ERROR`    | Cero could not send a join request. That attempt ended.                                               | Retry `cero.open` once connectivity returns.                                             |
| `UNKNOWN_EPOCH`    | The device lacks the key for that epoch.                                                              | Cero handles this internally. A removed member can see it in `onerror`.                  |

### Invalid inputs

- **Setup.** Check the phrase, the identity already in the directory, and the spec and
  extensions used at [build time](extensions.md#name-them-in-the-build).
- **Data.** Check required and undeclared fields. Use `set` for a single. Give each action
  an `after` hook. Accept the batch argument in `tx` and rotate keys outside it.
- **Contexts.** Use [one selector](handles.md#open-a-handle) to open a room. Call
  `suspend` and `resume` on `me`. Use `leave` on a room. You cannot erase the last device
  or leave other members without an owner.
- **Invites.** Check the role, reuse and recipient rules for [ordinary](handles.md#invite-someone)
  and [directed invitations](handles.md#invite-someone-you-know).

### Timeouts

| Operation                       | What happens next                                                                                          |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Join with an invite             | After 30 seconds, the request continues. Watch the room list for admission.                                |
| First open by ID on this device | Retry when a member's device is online.                                                                    |
| Link or recover                 | Reopen the same directory when another device is reachable. A failed `switch` keeps the previous identity. |
| Copy a profile or handle file   | After 30 seconds, `onerror` receives the timeout and Cero retries the copy.                                |
| Close                           | After 10 seconds on a step, `onerror` reports which step is waiting. The close continues.                  |

## Joining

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

A timed-out join can still succeed. Watch `me.room` for a row with `status === cero.STATUS.IN`.
For a denial, `err.reason` may be `'revoked'`, `'spent'`, `'removed'`, `'denied'` or the reason
supplied by the person who declined the request.

## Writing

A refusal can identify a permission (`write`, `assign`, `remove`), ownership (`own`), a hook
(`hook`), a file (`file`) or a built-in rule (`invite`, `rotate`, `member`, `device`, `request`).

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

The app controls where diagnostics go and how long to keep them. In the worker or in process,
set `onlog` to receive individual events. Set `logs` to keep a bounded history in memory.
Both options are independent and off by default.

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

Each event has `createdAt` in Unix milliseconds, `level` and `event`. Failures include a known
Cero `code` or `UNKNOWN`. A throw or rejected promise from the logger leaves the operation intact.

| Level                | Meaning                                                               |
| -------------------- | --------------------------------------------------------------------- |
| `cero.LOGS.INFO`     | The context opened, closed, suspended or resumed.                     |
| `cero.LOGS.WARN`     | An expected rejection, such as invalid input, a refusal or a timeout. |
| `cero.LOGS.ERROR`    | An unexpected failure that did not report itself as fatal.            |
| `cero.LOGS.CRITICAL` | The error has `fatal: true` or an explicit critical level.            |

The event names are `open`, `close`, `suspend`, `resume`, `startup`, `write` and `background`.
The default console handler and `onlog` omit messages, stacks, reasons, row contents, identifiers,
paths and credentials. Only the app can choose to persist these structured events.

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

`me.logs` is read-only and local to this running identity. Each row adds an ephemeral `id`.
History starts empty on the next launch and never enters a database or replication.
The UI reads the worker's history over IPC. With `logs: 0`, reads return an empty page.
Use `onlog` to capture a failed boot before there is a `me` to query.

## Background errors

Catch a rejected operation at the call site. Use `onerror` for background work such as
replication, pairing and mirroring. In process it receives the original error. In a split
app, the worker sends errors to connected clients and calls its own `onerror` when no client
is listening. An unexpected handler failure can also reject the call that triggered it.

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

The app owns recovery. A worker failing to start, a locked store or a disconnected pipe can
prevent the first connection. Treat a failed open as a startup failure even when the error
has no level. Only a successful `peek` returning `null` means the store is new.
Offer retry or a restart without creating another identity or deleting the store.

`cero.close(me)` still rejects when a step fails, but only after every step ran, so the storage lock is never left held.

A close step that runs for 10 s reaches `onerror` once, as a `TIMEOUT` whose message names the step (`closing the network timed out`), and the close keeps waiting for it. A close that never returns tells you there what it waits on.

## Next

- [API reference](api.md): which call throws what.
- [Core primitives](core.md): where most of these codes start.
- [Apps](apps.md): the worker and the UI, where errors cross.
