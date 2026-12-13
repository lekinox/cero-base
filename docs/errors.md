# Errors

[Docs](README.md) · Previous: [API reference](api.md) · Next: [Core primitives](core.md)

Every code Cero and Core throw, when you see it, and what to do.

```js
import { cero } from '@cero-base/cero'

// me from cero()
try {
  await cero.put(me.todos, { nope: 1 })
} catch (err) {
  err.code // 'INVALID': todos has no field nope
}
```

## Match on the code

- Use `err.code` to decide what the app can do. In process, `CeroError.isCeroError(err)` from `@cero-base/core/errors` also identifies Cero errors. Platform errors can come from storage or networking.
- Over IPC, the UI receives an `Error` with the worker's `message` and `stack` when available. It also gets `level` and any `code`, `rule`, `reason` and `fatal`. A refused write keeps `err.rule` and a denied join keeps `err.reason`. Keep these details in trusted app code. A stack or message can contain a path, a key or a phrase.

For `INVALID`, check `err.rule` when present. A `phrase` error means the recovery
phrase failed validation. A `last-owner` error means another member must become an
owner before this owner can leave. Show a fixed hint for each rule and keep private
details out of notifications.

## Codes

| Code               | You see it when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Do                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `REQUIRED`         | `spec` is missing in `cero()`, `peek()` or `serve()`, both `phrase` and `invite` missing in `cero.switch()`, `storage` in `serve()`. In Core: a primitive's `store`, `identity`, `network` or `mailbox`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Pass it.                                                                                                              |
| `INVALID`          | An argument or call failed a check, named in the message: a missing `dir`, a field the schema does not declare, a row missing a required field, an action with no `after` hook, `cero.leave` on the root, erasing the last device, the last owner leaving a handle others are in, `put` on a single, `open` with an argument it does not know, `can` with a permission it does not know, `suspend` or `resume` on a handle, `discover` with anything but `true` or `false` and a `{ topic }`, a `transact` callback that takes no argument, `rotate` inside `transact`, `cero()` without the extension list the spec was built with, a phrase that is not BIP-39, a `phrase` in `cero()` for another identity than the `dir` holds, an invite role that is not a role or a reusable one above member, `accept` above the invite's role, an invite `from` a handle on the root, with no `to`, with `data`, or `to` someone already a member or with an invite there already. | Fix the call.                                                                                                         |
| `CLOSED`           | A call on a closed context, or an open still in flight when `me` closes. A join waiting in `cero.open` when `me` closes: it resumes on the next open.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Reopen, or wait for the join to land.                                                                                 |
| `CHANNEL_MISMATCH` | `dir` keeps the first channel it is opened with, and this open passes another, or none.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Open with its channel, or use another `dir`.                                                                          |
| `NOT_READY`        | Core only: a call before `await x.ready()`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Await `ready()` first.                                                                                                |
| `CONFLICT`         | A core on this device forked, usually because a data dir was copied to another machine. It reaches `onerror`; nothing resyncs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Stop using the copy. A second device starts from the phrase.                                                          |
| `DESTROYED`        | Core only: a call on a destroyed `Discovery`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Join the topic again.                                                                                                 |
| `UNKNOWN`          | A name the spec does not have (a ref, a handle type, an action), a handle id not in your list, a request already settled or not seen yet, an invite `from` a handle `to` someone who is not a member of it or has no device there.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Check the name against the built spec, or read the list again.                                                        |
| `NOT_WRITABLE`     | This device cannot write here: a reader, a removed member, or a join not let in yet.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Show the handle read-only.                                                                                            |
| `TIMEOUT`          | Recovery or an accepted link found no device of yours within `pairingTimeout`. A timed-out `cero.switch` keeps the previous identity. A join was not answered within 30 s: it goes on. A handle opened by id for the first time on this device while none of the handle's devices is online. A step of a close ran for 10 s: the close goes on. A file `sync('profile')` or `sync('handles')` copies was held by no device online within 30 s: it reaches `onerror` and the copy is tried again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Retry when another device is online. A join lands on its own.                                                         |
| `BEHIND`           | The handle, or the root, is at a newer version of the app than this device: a write, `invite`, `accept`, `decline`, `revoke`, `rotate`, or joining with an invite written at that version.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Ask for the update; `status.behind` has the version. Reads go on, and `leave` goes through unless the root is behind. |
| `UNSUPPORTED`      | A write names a field, a collection, a single or an action held back with `t.later` that the handle has not turned on. An invite `to` a member in a handle at an older version of the app, or `from` one: an owner's or an admin's device on the newer one moves it forward. Over RPC: opening or joining a handle from inside a handle.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Leave it out until `cero.supports` says it is on. Open handles from `me`.                                             |
| `INVALID_INVITE`   | The invite string does not parse: bad z32, a bad envelope, an unknown version.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Ask for a fresh one.                                                                                                  |
| `EXPIRED`          | The invite is past its `ttl`: joining with it, or `cero.accept` on a request it brought.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Ask for, or mint, a fresh one.                                                                                        |
| `DENIED`           | A member turned your join away, with their `err.reason`, or the handle did: `'revoked'`, `'spent'` (a single-use invite already used), `'removed'` (an invite minted before your removal, or spent by one), `'denied'` (an invite made `to` someone else). Or your role falls short: an invite above your own role, an invite `from` a handle you cannot write in, `revoke` without the remove permission.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Tell the user; nothing to retry.                                                                                      |
| `CANCELLED`        | A join waiting in `cero.open` when you `cero.cancel` it, and `open` again with the invite of a join you cancelled.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Ask for a fresh invite to join after all.                                                                             |
| `REFUSED`          | A rule refused your write, on every peer, and its whole batch is dropped. `err.rule` identifies the rule. `'write'` your role cannot write, `'own'` another member's row, `'hook'` a hook said no, `'assign'` a role beyond your rank, `'remove'` a member you do not outrank, `'file'` a file id that is not one, or `'invite'`, `'rotate'`, `'member'`, `'device'`, `'request'`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Show it as not allowed.                                                                                               |
| `NETWORK_ERROR`    | Writing or announcing a join failed. The join has ended.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Call `cero.open` again.                                                                                               |
| `UNKNOWN_EPOCH`    | Handled inside the handle. A removed member may see it on `onerror`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Ignore it.                                                                                                            |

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

A join that timed out lands on its own: its row in `cero.watch(me.room)` reads `in` once it does.

## Writing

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
