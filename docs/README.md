# Cero guides

**Start with the [chat example](../README.md#quick-start)** to save and read your first message.
The [full quickstart](quickstart.md) walks through an interactive app you can run in two terminals.

> [!IMPORTANT]
> Coming from 3.x? Read the [4.0 migration guide](api.md#upgrading-from-311) and
> [changelog](../CHANGELOG.md) before you build a spec or open a data directory.

Keep the **[Cero cheat sheet](cheatsheet.md)** handy or [print it](../output/pdf/cero-cheat-sheet.pdf).

## Learn the basics

| Task                                                                             | Guide                           |
| -------------------------------------------------------------------------------- | ------------------------------- |
| Choose what stays on this device, syncs across your devices or belongs to a room | [Schema](schema.md)             |
| Add, edit and watch rows, filter a page, save a file or group writes             | [Data](data.md)                 |
| Create a room, invite people and control who can write                           | [Sharing](handles.md)           |
| Link a second device, recover an identity or remove a lost device                | [Your devices](identity.md)     |
| Understand offline writes, conflicts and key rotation                            | [How it works](how-it-works.md) |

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

Direct sync works without any of these services. Pick the one that matches your app's needs.

- **Peers come online at different times.** A [mirror](../services/mirror/README.md) stores encrypted blocks.
- **Peers cannot connect directly.** A [relay](../services/relay/README.md) forwards encrypted traffic.
- **The app is running with a room closed.** [Pulse](../services/pulse/README.md) tells the app to sync that room.
- **The phone app is closed.** The [push gateway](../services/push/README.md) forwards notifications from a mirror to Firebase. Follow the [app setup](network.md#push-notifications) too.

## Look something up

- [API reference](api.md) covers verbs, arguments, return values, status codes and worker options.
- [Errors and logs](errors.md) explains how to handle failures and collect diagnostics.
- [Core primitives](core.md) covers the lower-level building blocks.
- [Developer tools](../packages/tools/README.md) shows how to inspect a running app.
- [Cero skill](../skills/cero/SKILL.md) gives coding agents a short version of the guides.
