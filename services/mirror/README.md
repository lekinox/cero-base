# mirror

Run a mirror when your users are not online at the same time. It keeps an encrypted copy of your
rooms' data, so a device can sync after the sender has gone offline. The mirror cannot read that
data. It runs [blind-peer](https://github.com/holepunchto/blind-peer).

## Run locally

Start the mirror in a folder where it can keep its data. `--max-storage` is in megabytes.

```sh
npx blind-peer-cli --storage ./data --max-storage 20000
```

Leave it running and copy the public key after `Listening at` in the log.

## Connect an app

Give every device of your app the same `mirrors` list.

```js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const me = await cero('./data', spec, { mirrors: ['PASTE_PUBLIC_KEY_HERE'] })
```

With a [worker](../../docs/apps.md), pass `mirrors` to `serve`. [Sync through a
mirror](../../docs/network.md#sync-through-a-mirror) explains how devices exchange updates and
invitations through it.

## Deploy on a server

Run this from `services/mirror` on a server with Docker.

```sh
docker compose up -d --build
docker compose logs blind-peer
```

Copy the key after `Listening at` into your app's `mirrors`. Keep the `49737:49737/udp` port mapping
and allow that UDP port through the firewall. The mirror needs no domain. Keep the `blind-peer-data`
volume across deployments. It holds the mirror's identity and data, and a new volume means a new
key.

On Coolify, create a Docker Compose resource with the base directory `/services/mirror`, deploy it
and read the key in **Logs**.

## Storage and redundancy

`MAX_STORAGE` in `docker-compose.yml` caps the space for all apps, in megabytes. The default is
20,000. When the mirror is full, it removes the least recently used data first.

For redundancy, run a second mirror on another machine and pass both keys with `mirrors: [keyA,
keyB]`.

## Push notifications

To pass notifications to a [push gateway](../push/README.md), set `PUSH_GATEWAY_KEY` in the mirror's
environment to the key the gateway logs, then redeploy the mirror. Only the gateway needs the
Firebase credentials.

### Run both together

The optional `push` profile starts a gateway beside the mirror. It builds from `../push`, so keep
both folders. The gateway reads its files from `./gateway` and keeps its key in the
`push-gateway-data` volume. Keep the same Compose project name so the gateway keeps its key.

For a new setup, run this once from `services/mirror`.

```sh
mkdir -p gateway
cp ../push/config.example.json gateway/config.json
```

[Configure the gateway](../push/README.md#configuration) in `gateway/`, including
`gateway/service-account.json`. Start both services and read the gateway's key.

```sh
docker compose --profile push up -d --build
docker compose logs push-gateway
```

Set `PUSH_GATEWAY_KEY` in the mirror's `.env` and run `docker compose --profile push up -d` again.
Set `COMPOSE_PROFILES=push` to turn on the profile for every run.
