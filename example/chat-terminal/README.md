# Terminal chat

Chat between two terminals with one Cero app. The [source](index.js) is a single Node.js file
that uses the [shared chat schema](../chat-backend/README.md).

## Send your first message

You need Git, Node.js 22 or newer, npm and an internet connection. Clone the repository, install
dependencies and build the shared spec once.

```sh
git clone https://github.com/lekinox/cero-base.git
cd cero-base
npm install
npm run build -w chat-backend
```

**Terminal A.** Start Alice. She creates a room. Keep her running and copy the whole line under
`# invite`. The phrase she prints recovers her identity, so keep it private and never send it to
a room member.

```sh
node example/chat-terminal/index.js --name alice
```

**Terminal B.** In the same folder, start Bob. Replace `PASTE_INVITE_HERE` with Alice's invite.

```sh
node example/chat-terminal/index.js --name bob --join PASTE_INVITE_HERE
```

Type a message and press Enter. It should appear in both terminals.

| Command in the chat | What it does                                     |
| ------------------- | ------------------------------------------------ |
| `/invite`           | Create another invite to this room.              |
| `/link`             | Invite another device of yours to this identity. |
| `/approve ID`       | Accept a device request once the IDs match.      |
| `/deny ID`          | Decline a device request.                        |
| `/quit`             | Close the store and exit.                        |

## Keep an identity between runs

Each run uses a new temporary folder, and so a new identity. To keep one, pass `--storage` from
the first run. Give each user a private folder of their own.

```sh
node example/chat-terminal/index.js --name alice --storage "$HOME/cero-alice"
```

Run it again to reopen your first room. `--help` lists every option.

## Link another device

1. On the original device, type `/link` and copy the **device invite** to your other device.
2. On the new device, in a checkout prepared as above, run this with that invite.

   ```sh
   node example/chat-terminal/index.js --link DEVICE_INVITE --storage "$HOME/cero-linked"
   ```

3. Both devices show a request ID. If they match, type `/approve ID` with the full ID on the
   original device. Type `/deny ID` for a request you do not expect.

## Recover with a phrase

Keep another device of that identity online, because it holds the data. On the new machine, use a
new storage folder. Type the phrase at the `# phrase:` prompt, so it stays out of shell history and
the process list.

```sh
node example/chat-terminal/index.js --phrase --storage "$HOME/cero-recovered"
```

If recovery times out, bring another device online and run it again with the same `--storage`,
without `--phrase`. See [Your devices](../../docs/identity.md).

## Tests

Run `npm test -w chat-terminal` from the repository root. The tests run the quickstart and cheat
sheet chats and this CLI on a local network. For manual tests, pass `--bootstrap host:port,...` or
set `CERO_BOOTSTRAP` to the same list on each device.
