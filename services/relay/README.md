# relay

A [blind relay](https://github.com/holepunchto/blind-relay) forwards encrypted traffic when
two devices cannot connect directly, for example on some mobile networks. Both devices
must be online. Use a [mirror](../mirror/README.md) to keep data available while a peer is offline.

## Run locally

From the repository root, run the following commands.

```sh
cd services/relay
npm install
KEY_FILE=./key PORT=49738 node relay.js
```

Leave the process running. Copy the public key after `Listening at` in the startup log.

To test connections and session limits, run `npm install` and
`node services/relay/test.mjs` from the repository root. The test starts its own
service on a private network.

## Connect an app

Give each device the same relay list. Replace `PASTE_PUBLIC_KEY_HERE` with the key you copied.

```js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const me = await cero('./data', spec, { relays: ['PASTE_PUBLIC_KEY_HERE'] })
```

For a worker, pass `relays` to `serve`. If you use [Core's Network](../../docs/core.md#network)
directly, the corresponding option is `relayThrough`.

## Deploy on Coolify

1. Create a Docker Compose resource from this repository. Set the base directory to
   `/services/relay`.
2. Keep the `49738:49738/udp` port mapping and allow UDP port 49738 through the
   host firewall. The service needs no domain.
3. Keep the `blind-relay-data` volume across deployments. It holds the relay key.
4. Deploy and open **Logs**. Copy the public key after `Listening at` into the app's `relays` list.

## Configuration

Keep the seed in `KEY_FILE` private. The container uses `/data/key` and listens on
UDP port `49738` by default. Set `PORT` to change it.

Any device can connect. Set the following environment variables to limit resource use.
The relay refuses to start if a limit is not a positive integer.

| Variable                | Default  | What it limits                                                           |
| ----------------------- | -------- | ------------------------------------------------------------------------ |
| `MAX_SESSIONS`          | 2000     | Concurrent sessions on the relay.                                        |
| `MAX_PER_KEY`           | 8        | Sessions for one device key.                                             |
| `MAX_PER_IP`            | 256      | Sessions per IPv4 address or IPv6 /64. Many phones may share an address. |
| `MAX_UNPAIRED_PER_IP`   | 16       | Sessions from that address still waiting for a peer.                     |
| `MAX_LINKS_PER_SESSION` | 16       | Peer connections per session.                                            |
| `PAIR_TIMEOUT`          | 10000 ms | Time to find a peer before the relay closes the session.                 |
| `IDLE_TIMEOUT`          | 60000 ms | Time a session can go without forwarding traffic.                        |

The relay closes connections that exceed a limit and rejects devices that try to pair
with themselves. Closing a session frees its slot.

## Capacity and redundancy

The relay forwards traffic without storing it. Size the server for the bandwidth your
peers will use. For redundancy, run a second relay on a separate machine and include
both public keys in the app's `relays` list.
