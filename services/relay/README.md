# relay

Run a relay when some of your users cannot connect to each other directly, as on some mobile
networks. Devices use the relay only when a direct connection fails. It passes their encrypted
traffic along and cannot read it. Both devices must be online. To reach a device that is offline,
use a [mirror](../mirror/README.md). The relay runs
[blind-relay](https://github.com/holepunchto/blind-relay).

## Run locally

From the repository root, run these commands.

```sh
cd services/relay
npm install
KEY_FILE=./key PORT=49738 node relay.js
```

Leave it running and copy the public key after `Listening at` in the log. `./key` holds the relay's
secret seed. Keep it private.

To test connections and session limits, run `npm install` and `node services/relay/test.mjs` from
the repository root. The test starts its own relay on a private network.

## Connect an app

Give every device of your app the same `relays` list.

```js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const me = await cero('./data', spec, { relays: ['PASTE_PUBLIC_KEY_HERE'] })
```

With a [worker](../../docs/apps.md), pass `relays` to `serve`. [Core's
Network](../../docs/core.md#network) calls the same option `relayThrough`.

## Deploy on a server

Run this from `services/relay` on a server with Docker.

```sh
docker compose up -d --build
docker compose logs blind-relay
```

Copy the key after `Listening at` into your app's `relays`. Keep the `49738:49738/udp` port mapping
and allow that UDP port through the firewall. The relay needs no domain. Keep the `blind-relay-data`
volume across deployments. It holds the relay's key, and a new volume means a new key.

On Coolify, create a Docker Compose resource with the base directory `/services/relay`, deploy it
and read the key in **Logs**.

## Configuration

The container keeps its seed in `/data/key` and listens on UDP port 49738. Set `KEY_FILE` or `PORT`
to change them.

Any device can use the relay. A session is one connection from a device to the relay. These
variables limit what the relay serves. It refuses to start if a limit is not a positive integer.

| Variable                | Default  | What it limits                                    |
| ----------------------- | -------- | ------------------------------------------------- |
| `MAX_SESSIONS`          | 2000     | Sessions on the relay at once                     |
| `MAX_PER_KEY`           | 8        | Sessions from one device                          |
| `MAX_PER_IP`            | 256      | Sessions from one IPv4 address or IPv6 /64        |
| `MAX_UNPAIRED_PER_IP`   | 16       | Sessions from one address still waiting for peers |
| `MAX_LINKS_PER_SESSION` | 16       | Peers one session can connect to                  |
| `PAIR_TIMEOUT`          | 10000 ms | Time to find a peer before the session closes     |
| `IDLE_TIMEOUT`          | 60000 ms | Time a session can go without traffic             |

Many phones can share one address, so keep `MAX_PER_IP` generous. The relay closes a session that
goes over a limit or that tries to connect a device to itself. A closed session frees its slot.

## Capacity and redundancy

The relay stores nothing. Size the server for the bandwidth your users need. For redundancy, run a
second relay on another machine and put both keys in `relays`.
