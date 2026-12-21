# Cero Base

Cero Base is a decentralized peer-to-peer toolkit for building unstoppable apps. Devices store their own data and exchange encrypted updates without a central app server.

Cero Base is two packages: Core (`@cero-base/core`, the primitives) and Cero (`@cero-base/cero`, the SDK apps use). Say "Cero Base" for the project, "Cero" and "Core" for the packages, `cero` in code.

Read `docs/README.md` first, then `skills/cero/SKILL.md` for the short version of the API. The source wins over both.

## Layout

```text
packages/core    @cero-base/core   identity, database, network, mailbox, pairing, storage, blobs, rpc, call, push
packages/cero    @cero-base/cero   the SDK: cero(), operators, handles, extensions, serve/cero
packages/tools   @cero-base/tools  devtools tap, not documented yet
example/         chat-backend (shared spec), chat-terminal, chat-desktop (Electron), chat-mobile (Expo)
docs/            the guides, one flat folder
skills/cero      self-contained agent skill, install at ~/.agents/skills/cero/
services/mirror  a blind-peer mirror to self-host
services/push    the app's Firebase push gateway
services/pulse   notifications for closed handles
services/relay   a blind relay for connections
```

ESM everywhere. The three packages publish at one version, in lockstep.

## Commands

```sh
npm install
npm test                  # Bare, one shared pool, temporary RAM storage when available
npm run test:disk         # uncached Bare run with the system temporary directory
TEST_JOBS=1 npm test      # run one file at a time
npm run test:node         # the same suites under Node
npm run test:core         # one package
npm run test:capacity     # outside the suite, about a minute: a launch, a change and memory from 1,000 to 100,000 handles; -- --max 1000000 adds a million
npm run test:rooms        # outside the suite, under a minute: one device in 100 to 5,000 rooms, a launch with all closed, one opened and written, 16 opened and closed
npm run test:members      # outside the suite, about eight minutes: one room of 1,000 to 100,000 members, every device a writer or five, an open, a sync to another device, a write, reads; -- --max 10000 stops there
npm run test:burst        # outside the suite, about five minutes: one device in 100 rooms, writes at random from 20 others, from 80 at once, then with every room closed, none may be lost; SCENARIO=lone runs one
npm run lint              # prettier + lunte (only the globals Bare has) + docs name only API the source has + each package exports what scripts/exports.json lists
npm run outdated          # what is behind its latest release, by folder, in about a second
npm run build:types --workspaces --if-present   # regenerate types/ from JSDoc, commit the result
npm run build:skill                             # regenerate skills/cero/references from docs/, commit the result
npm run release <patch|minor|major>             # CI green on the commit, smoke, tag, publish, push
```

A single file: `cd packages/core && npx brittle-bare test/database/database.test.js`, or `brittle-node` for Node.

## Rules

- Runs on Node and Bare. Import built-ins plainly, never with a `node:` prefix. Bare has no Node globals: import `process` (the imports map picks bare-process), `AbortController` from bare-abort-controller, and `fetch` from the test helpers.
- Use the `cero.` facade in app code and examples: `cero.put`, `cero.get`, `cero.open`. No aliased named imports.
- Every Core primitive is built the same way: `new X({ … })` with one options object, then `await x.ready()`. No static factories, no positional arguments.
- Short names: `writer`, not `writerPubkey`. Function declarations for module helpers, no underscore prefix on them. Class privates keep `_`.
- Comments only where the why is not obvious, one line, no narration of what the code does, no version numbers, no history of past bugs, no section labels.
- Fix the root cause and avoid compatibility shims. Before removing an old path, verify that existing user data remains intact and accessible.
- Nothing in this repo names another product. Dependency names are the exception.
- Tests live under `test/<module>/` mirroring `src/`, one file per module with unit and RPC cases together. Cero uses `test/utils.js` for helpers. Core and Tools use `test/helpers/index.js`. Fixtures live in `test/fixtures/`.
- Wait on conditions with `waitFor` / `waitUntil`, never a bare sleep. Every peer gets `bootstrap: testnet.bootstrap`, never the live DHT.
- Red-check every guard you add: delete it, watch its test fail, restore it.
- A change to what a write means in apply, with nothing stored changed, bumps `contract.version` in `packages/cero/src/build/schemas.js`: the app's next build raises its contract and devices on the old release skip the new writes.
- The `types/` folders and `skills/cero/references` (except `testing.md`) are generated. Never edit them by hand; CI diffs them.
- Release order is commit, bump, publish. Never publish uncommitted source. No co-author trailers in commits.
- Example apps' dependencies are hands-off: report drift, do not upgrade them.
- Notes, plans and evaluations go in `.Codex/` (ignored), never in `docs/`.
- A change to the public API updates `docs/`, the skill (`npm run build:skill`) and the examples in the same change, never later. `npm run lint` fails on a doc naming API the source no longer has.
