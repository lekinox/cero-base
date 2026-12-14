# mirror

A [blind-peer](https://github.com/holepunchto/blind-peer) mirror keeps encrypted blocks
available so room members can sync even when they come online at different times.
The mirror cannot read the contents.

## Run locally

Run this in a directory where the mirror can keep its data.

```sh
npx blind-peer-cli --storage ./data --max-storage 20000
```

Leave the process running. Copy the public key after `Listening at` in the startup log.

## Connect an app

Replace `PASTE_PUBLIC_KEY_HERE` with the key you copied. Use the same list on each device.

```js
import { cero } from '@cero-base/cero'
import { spec } from './spec/index.js'

const me = await cero('./data', spec, { mirrors: ['PASTE_PUBLIC_KEY_HERE'] })
```

For a worker, pass `mirrors` to `serve`. The [network guide](../../docs/network.md#sync-through-a-mirror)
explains how peers exchange updates and invitations through a mirror.

## Deploy on Coolify

1. Create a Docker Compose resource from this repository. Set the base directory to
   `/services/mirror`.
2. Keep the `49737:49737/udp` port mapping and allow UDP port 49737 through the
   host firewall. The service needs no domain.
3. Keep the `blind-peer-data` volume across deployments. It holds the mirror identity and encrypted blocks.
4. Deploy and open **Logs**. Copy the public key after `Listening at` into the app's `mirrors` list.

## Storage and redundancy

`MAX_STORAGE` in `docker-compose.yml` sets the total space for all apps in megabytes.
The default is 20,000 MB. When the mirror reaches the limit it removes the least recently
used blocks first.

For redundancy, run a second mirror on a separate machine and pass both public keys
to your apps with `mirrors: [keyA, keyB]`.

## Push notifications

By default only the mirror starts. To use a [standalone push gateway](../push/README.md),
set `PUSH_GATEWAY_KEY` in the mirror's environment to the public key the gateway logs, then
redeploy the mirror. Only the gateway needs the Firebase credentials.

### Run both together

The optional `push` profile builds the gateway from `../push`. Keep both service directories in
the checkout. Existing deployments keep their files in `./gateway` and their `push-gateway-data`
volume. Keep the same Compose project name to reuse the volume and the gateway's key.

For a new setup, run these commands from `services/mirror` once.

```sh
mkdir -p gateway
cp ../push/config.example.json gateway/config.json
```

[Configure the gateway](../push/README.md#configuration) in `gateway/`, including
`gateway/service-account.json`. Start both services and read the gateway's public key.

```sh
docker compose --profile push up -d --build
docker compose logs push-gateway
```

Set `PUSH_GATEWAY_KEY` in the mirror's `.env` and rerun `docker compose --profile push up -d`.
You can also set `COMPOSE_PROFILES=push` to enable the profile on every run.
