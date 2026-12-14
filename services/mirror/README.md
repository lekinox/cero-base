# mirror

A [blind-peer](https://github.com/holepunchto/blind-peer) mirror for cero apps — an
always-on relay that holds rooms' **encrypted** blocks so members sync even when never
online at the same time. It never sees your data.

This is a deploy artifact, not a package: it wraps [`blind-peer-cli`](https://github.com/holepunchto/blind-peer-cli)
in a container. There's no `package.json`, so it's not an npm workspace and adds nothing
to the monorepo install.

Deploy it, copy the public key it logs, and pass that to your apps:

```js
await cero(dir, spec, { mirrors: ['<public-key-from-logs>'] })
```

## Run locally

```sh
npx blind-peer-cli --storage ./data --max-storage 20000
# → logs: "Listening at <z32-public-key>"   ← that's your mirror key
```

## Deploy on Coolify

1. In Coolify: **+ New → Resource → Docker Compose** (or **Private Repository**,
   build pack _Docker Compose_). Point it at this repo; set the base directory to
   `services/mirror` if deploying the whole monorepo.
2. **No domain.** Publish the UDP port: keep the `ports` mapping `49737:49737/udp` from
   `docker-compose.yml` (Coolify: _Ports Mappings_ `49737:49737/udp`), and open it in the
   host firewall: `ufw allow 49737/udp`. An unfirewalled mirror means peers reach it
   directly instead of holepunching.
3. Keep the `blind-peer-data` volume **persistent**. The mirror's public key is derived
   from data there — wiping it changes the key (and every app's `mirrors` entry).
4. Deploy, open **Logs**, copy `Listening at <z32-public-key>`. That's your mirror key.

## Config

`MAX_STORAGE` (MB, in `docker-compose.yml`) caps disk; least-recently-used blocks are GC'd
past it, shared across every app the mirror holds. Default 20 GB.

## One mirror per box

For redundancy run this on a **separate** machine and pass both keys to your apps
(`mirrors: [keyA, keyB]`). Don't run multiple copies on one server — they share a failure domain, so it adds no redundancy.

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
