# Terminal chat

Run the same Cero app in two terminals. The [source](index.js) uses the
[shared chat schema](../chat-backend/README.md) directly in Node.js.

## Send your first message

From the repository root, install dependencies and build the shared spec once.

```sh
npm install
npm run build -w chat-backend
```

**Terminal A.** Start Alice. Keep her process running and copy the full line after
`# invite`. The recovery phrase is private. Never send it to a room member.

```sh
node example/chat-terminal/index.js --name alice
```

**Terminal B.** From the same repository root, replace `PASTE_INVITE_HERE` with
Alice's room invite.

```sh
node example/chat-terminal/index.js --name bob --join PASTE_INVITE_HERE
```

Type a message and press Enter. You should see it in both terminals.

| Command in the chat | What it does                                                      |
| ------------------- | ----------------------------------------------------------------- |
| `/invite`           | Create another invitation to this room.                           |
| `/link`             | Invite another device to use your identity.                       |
| `/approve ID`       | Accept the device request after comparing the ID on both devices. |
| `/deny ID`          | Decline the device request.                                       |
| `/quit`             | Close the store and exit.                                         |

## Keep an identity between runs

By default, each run uses a fresh temporary directory. For a persistent identity, pass
`--storage` from the first run. Use a separate directory for each user and keep it private.

```sh
node example/chat-terminal/index.js --name alice --storage "$HOME/cero-alice"
```

Repeat that command to reopen the first room. Use `--help` for all startup flags.

## Link another device

1. Type `/link` on the original device. Copy the **device invite** to your other device.
2. On the new device, run the following command from the prepared checkout.
3. Compare the request IDs. On the original device type `/approve ID` if they match,
   replacing `ID` with the full request ID. Use `/deny ID` for an unexpected request.

```sh
node example/chat-terminal/index.js --link DEVICE_INVITE --storage "$HOME/cero-linked"
```

## Recover with a phrase

Keep a device of that identity online. On the new machine, use a fresh storage directory.
Type your phrase at the prompt so it stays out of shell history and the process list.

```sh
node example/chat-terminal/index.js --phrase --storage "$HOME/cero-recovered"
```

If recovery times out, bring another device online and retry with the same `--storage`
directory, omitting `--phrase`. See [Your devices](../../docs/identity.md).

## Tests

Run `npm test -w chat-terminal` at the repository root. The tests exercise the guide
and the CLI on a local network. For manual tests, pass `--bootstrap host:port,...`
or set `CERO_BOOTSTRAP` to the same list on each device.
