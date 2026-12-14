# push

The push gateway forwards encrypted notifications from a [mirror](../mirror/README.md) to
Firebase. Run one gateway per app. The mirror reaches it by public key, so the gateway can
run on a separate host without a published port.

## Configuration

For a standalone deployment, work in `services/push`. For the mirror's optional
[`push` profile](../mirror/README.md#run-both-together), put both files in
`services/mirror/gateway` and follow the mirror's startup instructions.

1. Copy `config.example.json` from this directory to `config.json` in the chosen directory.
   Set `apnsTopic` to the iOS bundle ID. Set `notification.title` and `notification.body` to
   the fallback text iOS can show if the worklet times out.
2. Save the app's Firebase service account key beside it as `service-account.json`.
   Enable APNs in Firebase for iOS. Keep the key private and readable by the container's
   `app` user. Compose mounts both files read-only.

## Run independently

From `services/push` with both files in place, start the gateway and read its public key.

```sh
docker compose up -d --build
docker compose logs push-gateway
```

Copy the value after `Public key:` into the mirror's `PUSH_GATEWAY_KEY` and redeploy the mirror.
Use the [app setup guide](../../docs/network.md#push-while-the-app-is-dead) to enable delivery.

The `push-gateway-data` volume holds the gateway identity. Keep it across deployments.
Standalone and mirror projects have separate volumes by default. If you switch from the
profile to a fresh standalone deployment, update the mirror with the new public key and stop
the old gateway. Never run two gateways against the same storage.
