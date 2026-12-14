# pulse

Pulse helps a running app sync rooms it has closed. When a member writes, the service
sends other devices a timestamp. The devices fetch the data from peers or a mirror.
The service stores one timestamp per room under a key derived from the room's current
encryption key. It cannot read the messages.

For notifications while the app is closed, see the [push gateway](../push/README.md).

## Run locally

From the repository root, run the following commands.

```sh
cd services/pulse
npm install
STORAGE="$HOME/cero-pulse" PORT=49739 node pulse.js
```

Leave the process running. Copy the public key after `Listening at` in the startup log.

To test sync and recovery after a restart, run `npm install` and
`node services/pulse/test.mjs` from the repository root. The test starts its own
service on a private network.

## Connect an app

Replace `PASTE_PUBLIC_KEY_HERE` with the key you copied. Add Pulse to the app's
`extensions.js` beside `build.js`. The `bundled` list keeps the default sync rules.

```js
// extensions.js
import { bundled, pulse } from '@cero-base/cero/extensions'

export const extensions = [...bundled, pulse('PASTE_PUBLIC_KEY_HERE')]
```

Rebuild the spec so the app has the local `me.local.pulses` collection.

```js
// build.js
import { build } from '@cero-base/cero/build'
import { schema } from './schema.js'

await build('./spec', schema, { extensions: '../extensions.js' })
```

The module path is relative to `spec/`. See [Sync closed rooms](../../docs/network.md#bring-closed-handles-up-to-date)
for inline extensions and how to show unread activity.

## Deploy on Coolify

1. Create a Docker Compose resource from this repository. Set the base directory to
   `/services/pulse`.
2. Keep the `49739:49739/udp` port mapping and allow UDP port 49739 through the
   host firewall. The service needs no domain.
3. Keep the `pulse-data` volume across deployments. It holds the service key and room timestamps.
4. Deploy and open **Logs**. Copy the public key after `Listening at` into `pulse(key)` and rebuild the app spec.

## Configuration

| Variable    | Default        | Purpose                                                    |
| ----------- | -------------- | ---------------------------------------------------------- |
| `STORAGE`   | `/data`        | Private directory for the key and room timestamps.         |
| `PORT`      | `49739`        | UDP port to listen on.                                     |
| `BOOTSTRAP` | Public network | Comma-separated `host:port` entries for a private network. |

## Restarts and outages

Use `docker stop` or Ctrl+C to save pending timestamps before exit. A crash can lose
recent timestamps. The actual messages stay on members' devices.

Apps keep writing and syncing open rooms while Pulse is offline. They reconnect
automatically. If Pulse missed a timestamp for a closed room, opening the room or
receiving the next update lets the device catch up.

## Capacity

Pulse stores one timestamp per room on disk. Memory use grows with the number of
rooms each connected device follows. In one test, following 10,000 rooms from a single
device used about 4 MB of heap and 65 MB of process memory. Each write sends one
small update to each device following that room.
