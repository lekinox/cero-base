# Testing Cero apps

Full examples: `packages/cero/test/` and `example/chat-backend/test/` in the Cero Base repository.

**Contents**: [Runner conventions](#runner-conventions) · [Layout](#layout) ·
[The three test layers](#the-three-test-layers) · [Shared helpers](#shared-helpers) ·
[Two-peer replication recipe](#two-peer-replication-recipe) · [Recovery recipe](#recovery-recipe) ·
[Guard tests](#guard-rejection-tests) · [Watch streams](#testing-watch-streams) ·
[Rules](#rules)

## Runner conventions

- **brittle** 4 runs the tests. `npm i -D brittle` installs `brittle-node` and `brittle-bare`.
- An app tests under Node: `"test": "brittle-node test/*.test.js"`. When tests import `.ts`
  sources directly, use `"test": "NODE_OPTIONS='--import tsx' brittle-node test/*.test.js"`.
- In Cero Base, `npm test` builds each package's test fixtures and runs Bare. Pass
  `-- --force` to bypass the cache. The packages share a worker pool. Core's network
  timing tests run alone.
- Local Bare runs use real databases on a temporary RAM volume when available on
  macOS or Linux. Use `npm run test:disk` for an uncached run with the system
  temporary directory, as in CI. A RAM volume cannot verify persistence after power loss.
- Use `TEST_JOBS=1 npm test -- --force` to run one whole file at a time. New files
  run automatically in their own process.
- To share a worker, import `test` from the package's test helpers and list the file
  in `scripts/suites.js`. Each entry gives the estimated seconds per partition.
  Workers divide cases by registration order and check the results against the full
  list. Each case must own its storage, peers and teardown. Set the file timeout
  before registering the first case.
- Bare has no Node globals. Tests import `process` (mapped to bare-process), `AbortController` from
  bare-abort-controller, and `fetch` from the test helpers.
- Run one file with `npx brittle-bare test/database/database.test.js`, or `brittle-node` for Node.
- Networked test files raise the timeout: `test.configure({ timeout: 60000 })`.
- Keep one test file per module, with its unit and RPC cases together.

## Layout

The packages mirror `src/` under `test/`:

```text
packages/core/test/
  helpers/index.js      makeStore, makeTestnet, makeNet, makePeer, pair, waitFor, waitForConnection, observe, ...
  fixtures/             schema.js, build.js, spec/ (written by pretest)
  database/ network/ …  one folder per src/ folder, one file per module
  manual/               benches, outside the suite
packages/cero/test/
  utils.js              joined, member, second, waitUntil, ceroOpen, ...; re-exports Core's helpers
  fixtures/ mocks/
  handle/ rpc/ …        one folder per area
  manual/               outside the suite; npm run test:burst, test:capacity, test:members, test:rooms
```

A nested test file imports one level up: `../../src/...`, `../helpers/index.js`
(Core) or `../utils.js` (Cero), and `../fixtures/spec/index.js`.

## The three test layers

| Layer                          | What it proves                  | Setup                                                    |
| ------------------------------ | ------------------------------- | -------------------------------------------------------- |
| **Plain modules**              | logic                           | plain brittle, no Cero, no network                       |
| **Operators and RPC**          | the shape of calls and results  | a fake handle, or a real worker and UI over `pair()`     |
| **Replication, roles, guards** | behavior across several devices | two real `cero()` peers on a local `@hyperswarm/testnet` |

```js
// worker and UI in one process
import { serve } from '@cero-base/cero/server'
import { cero } from '@cero-base/cero/client'

const [worker, ui] = pair()
const server = await serve(worker, spec, { storage: await t.tmp(), bootstrap: testnet.bootstrap })
t.teardown(() => server.close())
const me = await cero(ui, spec)
```

Assert that operators ran in the worker (returned rows carry `createdAt`) and that `status`,
`requests` and pending joins in `me.room` read the same on both sides. A UI context has no
`identity`: use `me.id`.

## Shared helpers

Core keeps these in `test/helpers/index.js` and Cero in `test/utils.js`; an app can use either.
Tune only the timeouts:

```js
import createTestnet from '@hyperswarm/testnet' // devDependencies: @hyperswarm/testnet, streamx
import { Duplex } from 'streamx'

export async function makeTestnet(t, size = 3) {
  const net = await createTestnet(size)
  t.teardown(() => net.destroy(), { order: 100 }) // destroyed last
  return net
}

export async function waitUntil(fn, timeout = 15000, step = 50) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const v = await fn()
    if (v) return v
    await new Promise((r) => setTimeout(r, step))
  }
  throw new Error('timeout waiting for condition')
}

export function pair() {
  const a = new Duplex({ write: (data, done) => done(null, b.push(data)) })
  const b = new Duplex({ write: (data, done) => done(null, a.push(data)) })
  return [a, b]
}
```

A higher teardown `order` runs later: handles at the default, peers `{ order: 5 }`, stores
`{ order: 50 }`, the testnet `{ order: 100 }`. Add `.catch(() => {})` to each close so a failed
close does not hide the real failure.

## Two-peer replication recipe

```js
import test from 'brittle'
import { cero } from '@cero-base/cero'
import { spec } from '../spec/index.js'
import { makeTestnet, waitUntil } from './utils.js'

test.configure({ timeout: 60000 })

async function peer(t, testnet, name, opts = {}) {
  const me = await cero(await t.tmp(), spec, { name, ...opts, bootstrap: testnet.bootstrap })
  t.teardown(() => cero.close(me).catch(() => {}), { order: 5 })
  return me
}

test('invite + join replicates both ways', async (t) => {
  const testnet = await makeTestnet(t)
  const a = await peer(t, testnet, 'owner')
  const b = await peer(t, testnet, 'joiner')

  const roomA = await cero.open(a.room, { name: 'general' })
  const invite = await cero.invite(roomA, { role: 'member' })
  const roomB = await cero.open(b.room, { invite })
  await waitUntil(async () => (await cero.get(roomB.status)).data.writable)

  await cero.put(roomA.messages, { id: 'm1', text: 'hi' })
  const got = await waitUntil(async () => (await cero.get(roomB.messages, 'm1')).data)
  t.is(got.text, 'hi', 'A to B')

  await cero.put(roomB.messages, { id: 'm2', text: 'yo' })
  await waitUntil(async () => (await cero.get(roomA.messages, 'm2')).data) // B to A

  const memberB = await waitUntil(async () => (await cero.get(roomB.members, b.id)).data)
  t.is(memberB.role, 'member', 'joiner carries the invite role')
})
```

## Recovery recipe

The first device creates the identity, and its phrase recovers it on a second. Open the first
without a phrase: in an empty directory a phrase means "recover", and with no device of that
identity online the open rejects with `TIMEOUT`.

```js
const a = await peer(t, testnet, 'laptop')
await cero.put(a.notes, { text: 'from-a' })
const phrase = await cero.reveal(a)

const b = await peer(t, testnet, 'phone', { phrase })
t.is(b.id, a.id)
t.not(b.device.id, a.device.id) // a device of its own
await waitUntil(async () => (await cero.get(b.notes)).data.find((n) => n.text === 'from-a'))
```

## Guard rejection tests

A `before` hook runs on every peer inside each write, so every peer needs the same rules before
any write applies: register a guard in an extension's `setup`, which runs before the root opens.
A refused write rejects the writer's call with `REFUSED`. Test that on the writing handle, then
prove with a barrier write that the refused row never landed:

```js
const guard = {
  setup: (me) =>
    cero.hook(me.room.guests, {
      before: ({ op, row }) => op === 'del' || Boolean(row.name?.trim())
    })
}
// every peer: cero(dir, spec, { extensions: [guard], bootstrap: testnet.bootstrap })

await t.exception(cero.put(roomB.guests, blocked), /REFUSED/)
await cero.put(roomB.guests, permitted) // the barrier, from the same handle
await waitUntil(async () => (await cero.get(roomA.guests, permitted.id)).data)
t.absent((await cero.get(roomA.guests, blocked.id)).data, 'refused write never landed')
```

## Testing watch streams

Read a watch with one continuous `for await` or one lasting `'data'` listener, and match each
`{ data }` item against what you expect. With `{ changes: true }`, assert on `changes`. Repeated
`stream.once('data')` calls drop items that arrive between listeners. `observe()` in
`packages/core/test/helpers/index.js` does the matching.

## Rules

- Pass `bootstrap: testnet.bootstrap` to every `cero()`, never the live network.
- Give each peer its own storage from brittle's `await t.tmp()`.
- Assert replication by polling `get()` inside `waitUntil`, never with a bare sleep.
- **Red-check every guard**: delete it, watch its test fail, restore it. A test that stays green
  without its code proves nothing.
- Peers in separate processes on a loopback testnet can lose their first pairing connection and
  retry after the join timeout. Peers in one process do not.
