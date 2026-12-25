# Cero guides

These guides show how to build a peer-to-peer app with Cero.

**Start with the [chat example](../README.md#quick-start)**, then build the
[interactive chat](quickstart.md) in two terminals.
Keep the **[cheat sheet](cheatsheet.md)** handy, or [print it](../output/pdf/cero-cheat-sheet.pdf).

## Learn the basics

| Task                                                                             | Guide                           |
| -------------------------------------------------------------------------------- | ------------------------------- |
| Choose what stays on this device, syncs across your devices or belongs to a room | [Schema](schema.md)             |
| Add, edit and watch rows, filter a page, save a file or group writes             | [Data](data.md)                 |
| Create a room, invite people and control who can write                           | [Sharing](handles.md)           |
| Link a second device, recover an identity or remove a lost device                | [Your devices](identity.md)     |
| See how peers sync data, resolve conflicts and rotate keys                       | [How it works](how-it-works.md) |

## Build an app

| Task                                                  | Guide                                                             |
| ----------------------------------------------------- | ----------------------------------------------------------------- |
| Connect an Electron or Expo UI to a worker            | [Apps](apps.md) and [runnable examples](apps.md#run-the-examples) |
| Reuse app logic across the UI, worker and tests       | [Operators](operators.md)                                         |
| Enforce a rule on every device                        | [Extensions](extensions.md)                                       |
| Start a call, show connected peers and share a screen | [Calls](calls.md)                                                 |
| Configure sync, Bluetooth or background behavior      | [Network](network.md)                                             |
| Watch nearby devices join and leave                   | [Bluetooth discovery](network.md#sync-nearby-over-bluetooth)      |

## Choose an optional service

Devices sync directly without these services. Add one when your app needs it.

- **Peers come online at different times.** A [mirror](../services/mirror/README.md) holds your encrypted data while you are offline.
- **Peers cannot connect directly.** A [relay](../services/relay/README.md) forwards encrypted traffic.
- **A room is closed while the app runs.** [Pulse](../services/pulse/README.md) tells the app to sync that room.
- **The phone app is closed.** The [push gateway](../services/push/README.md) sends notifications from a mirror through Firebase. Follow the [app setup](network.md#push-notifications) too.

## Look something up

- [API reference](api.md) covers verbs, arguments, return values, status codes and worker options.
- [Errors and logs](errors.md) explains how to handle failures and collect diagnostics.
- [Core primitives](core.md) covers the lower-level building blocks.
- [Developer tools](../packages/tools/README.md) shows how to inspect a running app.
- [Release CLI](../packages/cli/README.md) shows how to release an app with several signers.
- [Cero skill](../skills/cero/SKILL.md) gives coding agents a short version of the guides.
