# pulse

Run Pulse when your app should hear about new messages in rooms it has closed. When a member writes,
Pulse sends the other members' devices a timestamp, and a running app syncs that room right away
from a peer or mirror. Pulse keeps one timestamp per room, under a key derived from the room's
current encryption key, which only members have. It never sees the messages.

To notify a phone while the app is closed, use the [push gateway](../push/README.md).

## Run locally

From the repository root, run these commands.

```sh
cd services/pulse
npm install
STORAGE="$HOME/cero-pulse" PORT=49739 node pulse.js
```

Leave it running and copy the public key after `Listening at` in the log.

To test sync and recovery after a restart, run `npm install` and `node services/pulse/test.mjs` from
the repository root. The test starts its own service on a private network.

## Connect an app

Pulse is an [extension](../../docs/extensions.md), code that every device of your app runs. Add it
to `extensions.js`, next to `build.js`. Keep `bundled`, the default extensions that sync profiles
and room names.

```js
// extensions.js
import { bundled, pulse } from '@cero-base/cero/extensions'

export const extensions = [...bundled, pulse('PASTE_PUBLIC_KEY_HERE')]
```

Pulse adds the local collection `me.local.pulses`, so rebuild the spec.

```js
// build.js
import { build } from '@cero-base/cero/build'
import { schema } from './schema.js'

await build('./spec', schema, { extensions: '../extensions.js' })
```

The `extensions` path is relative to `spec/`. [Sync closed
rooms](../../docs/network.md#bring-closed-handles-up-to-date) covers inline extensions and how to
show unread activity.

## Deploy on a server

Run this from `services/pulse` on a server with Docker.

```sh
docker compose up -d --build
docker compose logs pulse
```

Copy the key after `Listening at` into `pulse(...)` in your app's `extensions.js`. Keep the
`49739:49739/udp` port mapping and allow that UDP port through the firewall. Pulse needs no domain.
Keep the `pulse-data` volume across deployments. It holds the service key and the room timestamps,
and a new volume means a new key.

On Coolify, create a Docker Compose resource with the base directory `/services/pulse`, deploy it
and read the key in **Logs**.

## Configuration

| Variable    | Default        | Purpose                                                  |
| ----------- | -------------- | -------------------------------------------------------- |
| `STORAGE`   | `/data`        | Private folder for the key and room timestamps           |
| `PORT`      | `49739`        | UDP port to listen on                                    |
| `BOOTSTRAP` | Public network | `host:port` list, comma-separated, for a private network |

## Restarts and outages

Stop Pulse with `docker stop` or Ctrl+C so it saves recent timestamps first. A crash can lose recent
timestamps but no messages, which stay on members' devices.

While Pulse is down, apps keep writing and syncing the rooms they have open, and they reconnect on
their own. A closed room that missed a timestamp catches up when the device opens it or hears of the
next write.

## Capacity

Pulse stores one timestamp per room on disk. Its memory grows with the rooms each connected device
belongs to. In one test, one device in 10,000 rooms used about 4 MB of heap and 65 MB of process
memory. Each write sends one small update to each connected device in that room.
