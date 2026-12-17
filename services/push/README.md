# push

Run the push gateway when your phone app should show notifications while it is closed. Your
[mirror](../mirror/README.md) sends each notification to the gateway, still encrypted, and the
gateway hands it to Firebase. Run one gateway per app. The mirror reaches it by public key, so the
gateway can run on another host with no published port.

Choose one setup.

- **On its own**, on a separate host or project. Set up the two files below in `services/push`,
  then [start the gateway](#start-the-gateway).
- **Next to a mirror.** Follow [Run both together](../mirror/README.md#run-both-together).

## Configuration

For a new standalone gateway, run this once from `services/push`.

```sh
cp config.example.json config.json
```

1. In `config.json`, set `apnsTopic` to your iOS bundle ID. Set `notification.title` and
   `notification.body` to the text iOS shows if your app's notification worker does not answer in time.
2. Save the app's Firebase service account key beside `config.json` as `service-account.json`. For iOS,
   enable APNs in Firebase. Keep the key private and readable by the container's `app` user.
   Compose mounts both files read-only.

## Start the gateway

From `services/push`, with both files in place, start the gateway and read its public key.

```sh
docker compose up -d --build
docker compose logs push-gateway
```

Copy the value after `Public key:` into the mirror's `PUSH_GATEWAY_KEY` and redeploy the mirror. The
mirror needs only that key. The service account file stays on the gateway host. Then follow the [app
setup](../../docs/network.md#push-notifications) to turn on delivery.

## Keep the same gateway key

The `push-gateway-data` volume holds the gateway's identity. Keep it across deployments. A
standalone gateway and the mirror's profile use separate volumes by default. If you move from the
profile to a new standalone gateway, give the mirror the new key and stop the old gateway. Never run
two gateways on the same storage.
