import test from 'brittle'
import AbortController from 'bare-abort-controller'
import process from 'process'
import b4a from 'b4a'
import { promises as fs, rmSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

import { cero, put, set, get, del, open, watch, hook, t } from '../../../src/index.js'
import { build } from '../../../src/build/index.js'
import { decodeId } from '@cero-base/core/blobs/codec'
import { WAITS } from '../../../src/lib/constants.js'
import { sync, bundled } from '../../../src/extensions/index.js'
import { makeTestnet, waitUntil, waitForConnection, fetch } from '../helpers/index.js'

test.configure({ timeout: 45000 })

const here = dirname(fileURLToPath(import.meta.url))
const buildRoot = join(here, '..', 'fixtures', '.build-extensions')
process.on('exit', () => rmSync(buildRoot, { recursive: true, force: true }))

const base = {
  profile: t.single({ name: t.string, avatar: t.string }),
  notes: t.collection({ text: t.string }),
  room: {
    messages: t.collection({ text: t.string }),
    audits: t.collection({ text: t.string }),
    banned: t.collection({ reason: t.string })
  }
}

// Defined at module level — inside a brittle `(t) =>` callback, `t` is the test
// object, not the schema DSL.
const tagExtension = { schema: { members: t.extend({ tag: t.string }) } }

const appExtendSchema = {
  profile: t.single({ name: t.string, avatar: t.string }),
  members: t.extend({ tag: t.string }),
  room: { messages: t.collection({ text: t.string }) }
}

const customSchema = {
  profile: t.single({ name: t.string, status: t.string }),
  room: { messages: t.collection({ text: t.string }) }
}
const statusSync = sync('profile', { fields: { status: t.string } })

const noProfileSchema = {
  notes: t.collection({ text: t.string }),
  room: { messages: t.collection({ text: t.string }) }
}

const roomOnly = { room: { messages: t.collection({ text: t.string }) } }

// a handle type that has its own profile — what handleSync mirrors
const handleSchema = {
  room: {
    messages: t.collection({ text: t.string }),
    profile: t.single({ name: t.string, avatar: t.string })
  }
}

const handleTopicSchema = {
  room: {
    messages: t.collection({ text: t.string }),
    profile: t.single({ name: t.string, topic: t.string })
  }
}
const handleTopic = sync('handles', { fields: { topic: t.string } })

// avatars as files, on the profile and on a room's own profile
const fileSchema = {
  profile: t.single({ name: t.string, avatar: t.file }),
  room: {
    messages: t.collection({ text: t.string }),
    profile: t.single({ name: t.string, avatar: t.file })
  }
}
const fileSync = [
  sync('profile', { fields: { avatar: t.file } }),
  sync('handles', { fields: { avatar: t.file } })
]

// the bytes behind a resolved file, read through its url
async function bytesOf(file) {
  const res = await fetch(file.url)
  return res.ok ? b4a.from(new Uint8Array(await res.arrayBuffer())) : null
}

// a profile WIDER than the mirrored field set — reflect must not push the
// extra fields onto the handles row (they would fail its schema)
const handleWideSchema = {
  room: {
    messages: t.collection({ text: t.string }),
    profile: t.single({ name: t.string, topic: t.string, motto: t.string })
  }
}

// a list build gets in memory reaches cero() through its options
async function buildSpec(t, sub, sch = base, extensions = []) {
  const dir = join(buildRoot, sub)
  await fs.rm(dir, { recursive: true, force: true })
  t.teardown(() => fs.rm(dir, { recursive: true, force: true }))
  await build(dir, sch, { extensions })
  const { spec } = await import(pathToFileURL(join(dir, 'index.js')).href)
  return { spec, dir, extensions }
}

async function openCero(t, { spec, extensions }, opts = {}) {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, extensions, ...opts })
  t.teardown(() => me.close().catch(() => {}), { order: 5 })
  return me
}

async function openTwo(t, { spec, extensions }) {
  const testnet = await makeTestnet(t)
  const mk = async () => {
    const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, extensions })
    t.teardown(() => me.close().catch(() => {}), { order: 5 })
    return me
  }
  return { host: await mk(), joiner: await mk() }
}

async function memberType(dir) {
  const { schema: types } = JSON.parse(
    await fs.readFile(join(dir, 'main/schema/schema.json'), 'utf-8')
  )
  return types.find((x) => x.name === 'member')
}

// ─── after hook: write events ───────────────────────────────────────────────

test('after hook: fires on a single set with ctx { op, name, row }', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'after-single'))
  let ctx = null
  hook(me.profile, { after: (c) => (ctx = c) })
  await set(me.profile, { name: 'a' })
  t.is(ctx?.op, 'set')
  t.is(ctx?.name, 'profile')
  t.is(ctx?.row.name, 'a')
})

test('before hook: a single is guarded on del as well as set', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'before-single-del'))
  const seen = []
  hook(me.profile, {
    before: ({ op, existing }) => {
      seen.push([op, existing?.name ?? null])
      return op !== 'del'
    }
  })
  await set(me.profile, { name: 'kept' })
  await t.exception(del(me.profile), /REFUSED/, 'the wipe is refused')
  t.is((await get(me.profile)).data.name, 'kept')
  t.alike(seen.at(-1), ['del', 'kept'], 'the hook saw the delete with the stored row')
})

// a hook runs twice on the writer: once in its dry run, once at apply
test('after hook: fires on collection put / set / del', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'after-coll'))
  const ops = []
  hook(me.notes, { after: (c) => ops.push(c.op) })
  const { data } = await put(me.notes, { text: 'x' })
  await set(me.notes, { id: data.id, text: 'y' })
  await del(me.notes, data.id)
  // an upsert on a collection applies as an add, so a hook sees it as a put
  t.alike(ops, ['put', 'put', 'put', 'put', 'del', 'del'], 'fired on each write op')
})

test('after hook: only the named ref, and unsubscribes', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'after-filter'))
  let hits = 0
  const off = hook(me.profile, { after: () => hits++ })
  await put(me.notes, { text: 'x' })
  t.is(hits, 0, 'a different ref does not fire')
  await set(me.profile, { name: 'a' })
  t.is(hits, 2, 'the named ref fires')
  off()
  await set(me.profile, { name: 'b' })
  t.is(hits, 2, 'stops after unsubscribe')
})

test('after hook: multiple subscribers all fire', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'after-multi'))
  let a = 0
  let b = 0
  hook(me.profile, { after: () => a++ })
  hook(me.profile, { after: () => b++ })
  await set(me.profile, { name: 'x' })
  t.is(a, 2)
  t.is(b, 2)
})

test('after hook: a derived row written through ctx.put lands on every peer', async (t) => {
  const { host, joiner } = await openTwo(t, await buildSpec(t, 'hook-tx'))

  const room = await open(host.room, { name: null })
  const invite = await cero.invite(room, { role: 'member', ttl: 60_000 })
  const joined = await open(joiner.room, { invite })
  await waitForConnection(host.device.network)
  await waitForConnection(joiner.device.network)
  await waitUntil(() => joined.database.writable)

  const audit = (c) =>
    c.op === 'del'
      ? c.set('audits', { id: `a-${c.id}`, text: 'deleted' })
      : c.put('audits', { id: `a-${c.row.id}`, text: c.row.text })
  hook(room.messages, { after: audit })
  hook(joined.messages, { after: audit })

  const { data: row } = await put(room.messages, { text: 'hello' })
  const onHost = await waitUntil(async () => (await get(room.audits, `a-${row.id}`)).data)
  const onJoiner = await waitUntil(async () => (await get(joined.audits, `a-${row.id}`)).data)
  t.is(onHost.text, 'hello', 'the hook wrote the derived row')
  t.alike(onJoiner, onHost, 'byte for byte the same row on both peers')

  await del(room.messages, row.id)
  const edited = await waitUntil(async () => {
    const { data } = await get(joined.audits, `a-${row.id}`)
    return data?.text === 'deleted' ? data : null
  })
  t.is(edited.createdAt, onHost.createdAt, 'ctx.set merged over the row it found')
})

test('before hook: ctx.get reads the room as it stands at this op', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'hook-read'))
  const room = await open(me.room, { name: null })

  hook(room.messages, {
    before: async ({ memberId, get: read }) => {
      if ((await read(room.banned, memberId)).data) return false
    }
  })

  await put(room.messages, { text: 'fine' })
  await put(room.banned, { id: me.identity.id, reason: 'spam' })

  const err = await put(room.messages, { text: 'blocked' }).catch((e) => e)
  t.is(err.code, 'REFUSED', 'the rule read the ban it was written under')
  t.is((await get(room.messages)).data.length, 1)
})

// ─── before hook: write hooks ───────────────────────────────────────────────

test('before hook: returning false refuses the write', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'before-cancel'))
  hook(me.notes, { before: (c) => (c.row.text === 'no' ? false : undefined) })
  const err = await put(me.notes, { text: 'no' }).catch((e) => e)
  t.is(err.code, 'REFUSED', 'the writer learns at its own dry run')
  await put(me.notes, { text: 'yes' })
  const { data } = await get(me.notes)
  t.is(data.length, 1, 'refused write not stored')
  t.is(data[0].text, 'yes')
})

test('before hook: mutating ctx.row rewrites the stored row', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'before-mutate'))
  hook(me.notes, {
    before: (c) => {
      c.row.text = c.row.text.toUpperCase()
    }
  })
  const input = Object.freeze({ text: 'hi' })
  const { data: written } = await put(me.notes, input)
  t.is(input.text, 'hi', 'the submitted row stays intact')
  const { data } = await get(me.notes, written.id)
  t.alike(written, data, 'the write returns the row after the hook')
  t.is(data.text, 'HI', 'the hook decides what lands')
})

test('before hook: a mutated row lands identically on every peer', async (t) => {
  const { host, joiner } = await openTwo(t, await buildSpec(t, 'hook-mutate-two'))

  const room = await open(host.room, { name: null })
  const invite = await cero.invite(room, { role: 'member', ttl: 60_000 })
  const joined = await open(joiner.room, { invite })
  await waitForConnection(host.device.network)
  await waitForConnection(joiner.device.network)
  await waitUntil(() => joined.database.writable)

  const shout = (c) => {
    c.row.text = c.row.text.toUpperCase()
  }
  hook(room.messages, { before: shout })
  hook(joined.messages, { before: shout })

  const { data: submitted } = await put(room.messages, { text: 'shout' })
  const onHost = await waitUntil(async () => (await get(room.messages, submitted.id)).data)
  const onJoiner = await waitUntil(async () => (await get(joined.messages, submitted.id)).data)
  t.is(onHost.text, 'SHOUT', 'the rewrite landed')
  t.alike(onJoiner, onHost, 'and every peer derived the same row')
})

test('before hook: only the named ref, and unsubscribes', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'before-filter'))
  let hits = 0
  const off = hook(me.notes, {
    before: () => {
      hits++
    }
  })
  await set(me.profile, { name: 'a' })
  t.is(hits, 0, 'a different ref does not fire')
  await put(me.notes, { text: 'x' })
  t.is(hits, 2, 'the named ref fires')
  off()
  await put(me.notes, { text: 'y' })
  t.is(hits, 2, 'stops after unsubscribe')
})

test('before hook: refusing a del keeps the row', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'before-del'))
  const { data: row } = await put(me.notes, { text: 'keep' })
  hook(me.notes, { before: (c) => (c.op === 'del' ? false : undefined) })
  const err = await del(me.notes, row.id).catch((e) => e)
  t.is(err.code, 'REFUSED')
  const { data } = await get(me.notes)
  t.is(data.length, 1, 'del refused — row survives')
  t.is(data[0].id, row.id)
})

test('before hook: an operator called inside a hook throws INVALID', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'before-nested'))
  let err = null
  hook(me.notes, {
    before: async () => {
      try {
        await put(me.notes, { text: 'nested' })
      } catch (e) {
        err = e
      }
    }
  })
  await put(me.notes, { text: 'outer' })
  t.is(err?.code, 'INVALID')
  t.ok(/ctx\.put/.test(err.message), 'points at the ctx operators')
})

// ─── me.on('handle') ────────────────────────────────────────────────────────

test('me.on("handle"): fires on create and on re-open', async (t) => {
  const seen = []
  // the 'handle' event is an extension's open(ctx) now
  const me = await openCero(t, await buildSpec(t, 'handle-evt'), {
    maxIdleOpen: 0,
    extensions: [{ open: (room) => seen.push(room) }]
  })

  const room = await open(me.room, { name: null })
  t.is(seen.length, 1, 'fired on create')
  t.is(seen[0], room)

  const id = room.id
  await room.close()
  const reopened = await open(me.room, { id })
  t.is(seen.length, 2, 'fired on re-open')
  t.is(seen[1], reopened)
})

test('me.on("handle"): re-loading an already-open handle is idempotent — no re-sync', async (t) => {
  let fired = 0
  const me = await openCero(t, await buildSpec(t, 'handle-idempotent'), {
    extensions: [{ open: () => fired++ }]
  })

  const room = await open(me.room, { name: null })
  t.is(fired, 1, 'fired once on create')

  const { id } = room
  let cachedEvery = true
  for (let i = 0; i < 1000; i++) {
    if ((await open(me.room, { id })) !== room) cachedEvery = false
  }
  t.ok(cachedEvery, 'every re-load returned the same cached instance')
  t.is(fired, 1, 're-loading an open handle 1000x never re-fired — extensions sync once')
})

test('me.on("handle"): concurrent open() of the same id loads once', async (t) => {
  let fired = 0
  const me = await openCero(t, await buildSpec(t, 'concurrent-open'), {
    maxIdleOpen: 0,
    extensions: [{ open: () => fired++ }]
  })
  const room = await open(me.room, { name: null })
  const { id } = room
  await room.close() // drop it from me.children so the reopen goes through _load

  fired = 0
  const results = await Promise.all([
    open(me.room, { id }),
    open(me.room, { id }),
    open(me.room, { id })
  ])

  t.is(new Set(results).size, 1, 'concurrent opens resolve to the same instance')
  t.is(me.shared.contexts.length, 1, 'one child registered — no leak')
  t.is(fired, 1, 'handle event fired exactly once')
})

// ─── extensions: the list a build names ─────────────────────────────────────

// an extension nests by handle type like the app schema
const notes = {
  schema: { room: { todos: t.collection({ text: t.string }) } },
  setup: (me) => hook(me.room.todos, { before: ({ row }) => !!row.text.trim() })
}

test('extensions: a nested schema folds into the handle type', async (t) => {
  const { spec } = await buildSpec(t, 'ext-scope', base, [notes])
  t.ok(spec.handles.room.meta.refs.todos, 'todos landed on room')
  t.absent(spec.meta.refs.todos, 'not on the root')
  t.ok(spec.handles.room.meta.refs.messages, 'the app refs on room survived')
})

test('extensions: a setup hook on a type guards every room', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'ext-feature', base, [notes]))
  const room = await open(me.room, { name: 'r' })
  await put(room.todos, { text: 'kept' })
  await t.exception(
    put(room.todos, { text: '   ' }),
    /REFUSED/,
    'the setup hook refused the blank one'
  )
  t.alike(
    (await get(room.todos)).data.map((r) => r.text),
    ['kept']
  )
})

test('hooks: a hook on a type ref covers rooms already open, and off() lifts it', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'type-hook-late', base, [notes]))
  const room = await open(me.room, { name: 'early' })
  const off = hook(me.room.messages, { before: ({ row }) => row.text !== 'nope' })
  await t.exception(put(room.messages, { text: 'nope' }), /REFUSED/, 'the open room got the hook')
  const later = await open(me.room, { name: 'later' })
  await t.exception(put(later.messages, { text: 'nope' }), /REFUSED/, 'so did the next one')
  off()
  t.ok((await put(room.messages, { text: 'nope' })).data, 'lifted on the open room')
  t.ok((await put(later.messages, { text: 'nope' })).data, 'and on the later one')
})

test('hooks: a type hook registered while a handle opens runs on its ops', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'type-hook-pending'), { maxIdleOpen: 0 })
  const first = await open(me.room, { name: 'clinic' })
  const { id } = first
  await first.close()

  const opening = open(me.room, { id })
  await waitUntil(() => me.shared._contexts.size > 0, 10000, 1)
  const off = hook(me.room.messages, { before: ({ row }) => row.text !== 'nope' })
  const room = await opening
  await t.exception(
    put(room.messages, { text: 'nope' }),
    /REFUSED/,
    'the opening room got the hook'
  )
  off()
  t.ok((await put(room.messages, { text: 'nope' })).data, 'and off() lifts it')
})

test('hooks: a type hook lifted while a handle opens never runs on it', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'type-hook-pending-off'), { maxIdleOpen: 0 })
  const first = await open(me.room, { name: 'clinic' })
  const { id } = first
  await first.close()

  const opening = open(me.room, { id })
  await waitUntil(() => me.shared._contexts.size > 0, 10000, 1)
  const off = hook(me.room.messages, { before: ({ row }) => row.text !== 'nope' })
  off()
  const room = await opening
  t.ok((await put(room.messages, { text: 'nope' })).data, 'the write lands')
})

// a spec built from a module path carries its list; `source` is the module's body
async function buildModule(t, sub, source) {
  const dir = join(buildRoot, sub)
  await fs.rm(dir, { recursive: true, force: true })
  t.teardown(() => fs.rm(dir, { recursive: true, force: true }))
  await fs.mkdir(dir, { recursive: true })
  const src = pathToFileURL(join(here, '..', '..', '..', 'src', 'extensions', 'index.js')).href
  await fs.writeFile(join(dir, 'ext.js'), `import { t } from '${src}'\n${source}`)
  await build(join(dir, 'spec'), base, { extensions: '../ext.js' })
  const { spec } = await import(pathToFileURL(join(dir, 'spec', 'index.js')).href)
  const mod = await import(pathToFileURL(join(dir, 'ext.js')).href)
  return { spec, mod, dir }
}

test('extensions: a module named at build time reaches the runtime through the spec', async (t) => {
  const { spec, mod, dir } = await buildModule(
    t,
    'ext-module',
    `export let ran = 0
export const extensions = [
  { schema: { room: { todos: t.collection({ text: t.string }) } }, setup() { ran++ } }
]
`
  )
  t.is(spec.extensions, mod.extensions, 'the spec imports the extensions it was built from')
  t.ok(spec.handles.room.meta.refs.todos, 'and folded its schema')
  const types = JSON.parse(await fs.readFile(join(dir, 'spec/main/schema/schema.json'), 'utf-8'))
  const handle = types.schema.find((x) => x.name === 'handle')
  t.absent(
    handle.fields.find((f) => f.name === 'avatar'),
    'a named list leaves the bundled two out'
  )

  const me = await openCero(t, { spec })
  t.is(mod.ran, 1, 'setup ran with nothing registered')
  const room = await open(me.room, { name: 'r' })
  await put(room.todos, { text: 'through the spec' })
  t.is((await get(room.todos)).data[0].text, 'through the spec')
})

test('extensions: an object runs its setup with the ready handle', async (t) => {
  let captured = null
  const exts = [{ setup: (me) => (captured = me) }]
  const me = await openCero(t, await buildSpec(t, 'ext-obj', base, exts))
  t.is(captured, me)
})

test('extensions: a bare function is shorthand for { setup }', async (t) => {
  let captured = null
  const exts = [(me) => (captured = me)]
  const me = await openCero(t, await buildSpec(t, 'ext-fn', base, exts))
  t.is(captured, me)
})

test('extensions: every setup in the list runs', async (t) => {
  const ran = []
  const exts = [() => ran.push('a'), () => ran.push('b'), () => ran.push('c')]
  await openCero(t, await buildSpec(t, 'ext-multi', base, exts))
  t.alike(ran.sort(), ['a', 'b', 'c'])
})

test('extensions: the instance list replaces the one the spec carries', async (t) => {
  const { spec, mod } = await buildModule(
    t,
    'ext-override',
    `export let ran = 0
export const extensions = [() => { ran++ }]
`
  )
  const ran = []
  await openCero(t, { spec }, { extensions: [() => ran.push('instance')] })
  t.alike(ran, ['instance'])
  t.is(mod.ran, 0, 'the carried list did not run')
})

test('extensions: a schema-only extension merges and runs without a setup', async (t) => {
  const built = await buildSpec(t, 'ext-schema-only', base, [tagExtension])
  t.ok(
    (await memberType(built.dir)).fields.find((f) => f.name === 'tag'),
    'schema merged'
  )
  const me = await openCero(t, built)
  t.ok(me.id, 'cero ran fine with no setup')
})

test('extensions: a setup disposer runs on close', async (t) => {
  let disposed = false
  const exts = [() => () => (disposed = true)]
  const testnet = await makeTestnet(t)
  const { spec } = await buildSpec(t, 'ext-dispose', base, exts)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, extensions: exts })
  await me.close()
  t.ok(disposed, 'disposer called on me.close()')
})

test('extensions: a throwing setup rejects cero() without leaking', async (t) => {
  const exts = [
    () => {
      throw new Error('boom')
    }
  ]
  const testnet = await makeTestnet(t)
  const { spec } = await buildSpec(t, 'ext-throw', base, exts)
  await t.exception(
    cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, extensions: exts }),
    /boom/
  )
})

// ─── build: schema merge ────────────────────────────────────────────────────

test('build: app extend + extension extend combine on the same builtin', async (t) => {
  const exts = [sync('profile')]
  const { dir } = await buildSpec(t, 'combine', appExtendSchema, exts)
  const member = await memberType(dir)
  t.ok(
    member.fields.find((f) => f.name === 'tag'),
    'app extend kept'
  )
  t.ok(
    member.fields.find((f) => f.name === 'avatar'),
    'extension extend kept'
  )
})

// ─── cero is schema-agnostic ────────────────────────────────────────────────

test('cero(): works with a spec that has no profile', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'no-profile', noProfileSchema))
  const room = await open(me.room, { name: null })
  await put(room.messages, { text: 'ok' })
  const { data } = await get(room.messages)
  t.is(data.length, 1, 'create + write work without a profile')
})

// ─── profileSync ────────────────────────────────────────────────────────────

test('profileSync: declares its own profile when the app has none', async (t) => {
  const exts = [sync('profile')]
  const me = await openCero(t, await buildSpec(t, 'ps-byo', roomOnly, exts))
  t.ok(me.profile, 'profile ref exists — declared by the extension')

  await set(me.profile, { name: 'jb', avatar: 'a.png' })
  const room = await open(me.room, { name: null })
  const m = await waitUntil(async () => {
    const { data } = await get(room.members, me.identity.id)
    return data?.avatar === 'a.png' ? data : null
  })
  t.is(m.name, 'jb', 'synced from the extension-provided profile')
})

test('profileSync: mirrors profile onto your member row (open + edit)', async (t) => {
  const exts = [sync('profile')]
  const me = await openCero(t, await buildSpec(t, 'ps-solo', base, exts))

  await set(me.profile, { name: 'jb', avatar: 'a.png' })
  const room = await open(me.room, { name: null })
  const m1 = await waitUntil(async () => {
    const { data } = await get(room.members, me.identity.id)
    return data?.avatar === 'a.png' ? data : null
  })
  t.is(m1.name, 'jb', 'synced on room open')

  await set(me.profile, { name: 'jbb', avatar: 'b.png' })
  const m2 = await waitUntil(async () => {
    const { data } = await get(room.members, me.identity.id)
    return data?.name === 'jbb' ? data : null
  })
  t.is(m2.avatar, 'b.png', 'edit re-synced')
})

test('profileSync: syncs custom fields', async (t) => {
  const exts = [statusSync]
  const me = await openCero(t, await buildSpec(t, 'ps-custom', customSchema, exts))

  await set(me.profile, { name: 'x', status: 'busy' })
  const room = await open(me.room, { name: null })
  const m = await waitUntil(async () => {
    const { data } = await get(room.members, me.identity.id)
    return data?.status === 'busy' ? data : null
  })
  t.is(m.status, 'busy', 'custom field synced')
})

// an extension that writes on every open grows the log without bound and
// broadcasts to the whole room each time
test('extensions: reopening a handle with an unchanged profile writes zero new ops', async (t) => {
  const exts = [sync('profile'), sync('handles')]
  const me = await openCero(t, await buildSpec(t, 'ext-noop', base, exts))

  await set(me.profile, { name: 'jb', avatar: 'a.png' })
  const room = await open(me.room, { name: 'general' })
  await waitUntil(async () => {
    const { data } = await get(room.members, me.identity.id)
    return data?.avatar === 'a.png' ? data : null
  })
  await waitUntil(async () => {
    const { data } = await get(me.handles, room.id)
    return data?.name ? data : null
  })

  const rootLen = await settled(() => me.database.length)
  const roomLen = room.database.length
  const id = room.id
  await room.close()

  const again = await open(me.room, { id })
  await waitUntil(async () => (await get(again.members, me.identity.id)).data)
  t.is(await settled(() => me.database.length), rootLen, 'handle-sync skipped the unchanged row')
  t.is(again.database.length, roomLen, 'profile-sync skipped the unchanged member row')
})

test('extensions: reopening a handle with an unchanged file avatar writes zero new ops', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'ext-noop-file', fileSchema, fileSync))
  const { data: file } = await put(me.files, { data: b4a.from('av'), type: 'image/png' })
  await set(me.profile, { name: 'jb', avatar: file.id })
  const room = await open(me.room, { name: null })
  await waitUntil(async () => (await get(room.members, me.identity.id)).data?.avatar)

  const length = await settled(() => room.database.length)
  const id = room.id
  await room.close()
  const again = await open(me.room, { id })
  await waitUntil(async () => (await get(again.members, me.identity.id)).data)
  t.is(await settled(() => again.database.length), length, 'the avatar was not copied again')
})

// wait until a counter stops moving — asserting the ABSENCE of a write needs a
// bounded settle, not a fixed sleep
async function settled(fn, ms = 150) {
  let prev = await fn()
  for (;;) {
    await new Promise((r) => setTimeout(r, ms))
    const next = await fn()
    if (next === prev) return next
    prev = next
  }
}

test('bundled extensions: the default build equals naming the two by hand', async (t) => {
  const readSchema = async (dir) =>
    JSON.parse(await fs.readFile(join(dir, 'main/schema/schema.json'), 'utf-8'))

  const a = await t.tmp()
  await build(a, base)
  const b = await t.tmp()
  await build(b, base, { extensions: [sync('profile'), sync('handles')] })
  t.alike(await readSchema(a), await readSchema(b), 'same spec')

  const c = await t.tmp()
  await build(c, base, { extensions: [] })
  const handle = (await readSchema(c)).schema.find((x) => x.name === 'handle')
  t.absent(
    handle.fields.find((f) => f.name === 'avatar'),
    'an empty list leaves the builtins unextended'
  )
})

test('a default build carries the bundled extensions in the spec', async (t) => {
  const dir = join(buildRoot, 'ext-default')
  t.teardown(() => fs.rm(dir, { recursive: true, force: true }))
  await build(dir, base)
  const { spec } = await import(pathToFileURL(join(dir, 'index.js')).href)
  const names = (list) => list?.map((e) => e.name)
  t.alike(names(spec.extensions), names(bundled), 'spec.extensions is the list cero() runs')
})

test('extensions: [] at build means none at open', async (t) => {
  const { spec } = await buildSpec(t, 'ext-none-build', base, [])
  t.alike(spec.extensions, [], 'the spec carries the empty list')
  const me = await openCero(t, { spec })
  t.is(me.device.options.extensions.length, 0, 'neither bundled extension runs')
})

test('extensions: [] at open means none', async (t) => {
  const dir = join(buildRoot, 'ext-none-open')
  t.teardown(() => fs.rm(dir, { recursive: true, force: true }))
  await build(dir, base)
  const { spec } = await import(pathToFileURL(join(dir, 'index.js')).href)
  const me = await openCero(t, { spec }, { extensions: [] })
  t.is(me.device.options.extensions.length, 0, 'neither bundled extension runs')
})

test('extensions: a spec built from a list in memory opens only with that list', async (t) => {
  const { spec, extensions } = await buildSpec(t, 'ext-memory', base, [notes])
  await t.exception(openCero(t, { spec }), /INVALID/, 'no silent fallback to the bundled two')
  const me = await openCero(t, { spec, extensions })
  const room = await open(me.room, { name: null })
  await t.exception(put(room.todos, { text: ' ' }), /REFUSED/, 'the list it was built with runs')
})

test('profileSync: a joiner profile is visible on the host member list', async (t) => {
  const exts = [sync('profile')]
  const { host, joiner } = await openTwo(t, await buildSpec(t, 'ps-two', base, exts))

  const room = await open(host.room, { name: null })
  const invite = await cero.invite(room, { role: 'member', ttl: 60_000 })

  await set(joiner.profile, { name: 'guest', avatar: 'g.png' })
  const joined = await open(joiner.room, { invite })
  await waitForConnection(host.device.network)
  await waitForConnection(joiner.device.network)
  await waitUntil(() => joined.database.writable)

  const m = await waitUntil(async () => {
    const { data } = await get(room.members, joiner.identity.id)
    return data?.avatar === 'g.png' ? data : null
  })
  t.is(m.name, 'guest', 'joiner name visible to host')
  t.is(m.avatar, 'g.png', 'joiner avatar visible to host')
})

test("profileSync: a reader's name and avatar reach the room, though she writes nothing else", async (t) => {
  const exts = [sync('profile')]
  const { host, joiner } = await openTwo(t, await buildSpec(t, 'ps-reader', appExtendSchema, exts))

  const room = await open(host.room, { name: null })
  const invite = await cero.invite(room, { role: 'reader', ttl: 60_000 })

  const joined = await open(joiner.room, { invite })
  await waitForConnection(host.device.network)
  await waitForConnection(joiner.device.network)
  t.absent(joined.database.writable, 'a reader has no seat')
  await set(joined.members, { id: joiner.identity.id, tag: 'mine' })
  await set(joiner.profile, { name: 'reader', avatar: 'r.png' })

  const m = await waitUntil(async () => {
    const { data } = await get(room.members, joiner.identity.id)
    return data?.avatar === 'r.png' ? data : null
  })
  t.is(m.name, 'reader', 'her name reaches the host')
  t.is(m.role, 'reader', 'at her rank')
  t.absent(m.tag, 'and nothing else of her row')
})

test('profileSync: a room opened before the profile syncs once it is set', async (t) => {
  const exts = [sync('profile')]
  const me = await openCero(t, await buildSpec(t, 'ps-late', base, exts))

  const room = await open(me.room, { name: null })
  const { data: before } = await get(room.members, me.identity.id)
  t.absent(before?.avatar, 'no profile yet — member row not populated')

  await set(me.profile, { name: 'jb', avatar: 'a.png' })
  const m = await waitUntil(async () => {
    const { data } = await get(room.members, me.identity.id)
    return data?.avatar === 'a.png' ? data : null
  })
  t.is(m.name, 'jb', 'an already-open room syncs when the profile appears')
})

test('profileSync: a profile set on another device republishes here', async (t) => {
  const exts = [sync('profile')]
  const testnet = await makeTestnet(t)
  const { spec } = await buildSpec(t, 'ps-device', base, exts)

  const a = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, extensions: exts })
  t.teardown(() => a.close().catch(() => {}), { order: 5 })
  const room = await open(a.room, { name: null })

  let b = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, extensions: exts })
  b = await cero.switch(b, { phrase: await cero.reveal(a) })
  t.teardown(() => b.close().catch(() => {}), { order: 5 })
  await waitForConnection(a.device.network)
  await waitForConnection(b.device.network)

  // the row arrives on a by replication, not through a's own write path
  await set(b.profile, { name: 'jb', avatar: 'b.png' })

  const m = await waitUntil(async () => {
    const { data } = await get(room.members, a.identity.id)
    return data?.avatar === 'b.png' ? data : null
  })
  t.is(m.name, 'jb', "the other device's profile reached this device's rooms")
})

test('profileSync: a profile edit propagates to every open room', async (t) => {
  const exts = [sync('profile')]
  const me = await openCero(t, await buildSpec(t, 'ps-multi', base, exts))

  const avatarOf = (room, want) =>
    waitUntil(async () => {
      const { data } = await get(room.members, me.identity.id)
      return data?.avatar === want ? data : null
    })

  await set(me.profile, { name: 'jb', avatar: 'a.png' })
  const roomA = await open(me.room, { name: null })
  const roomB = await open(me.room, { name: null })
  await avatarOf(roomA, 'a.png')
  await avatarOf(roomB, 'a.png')

  await set(me.profile, { name: 'jb', avatar: 'b.png' })
  const a = await avatarOf(roomA, 'b.png')
  const b = await avatarOf(roomB, 'b.png')
  t.is(a.avatar, 'b.png', 'first room re-synced')
  t.is(b.avatar, 'b.png', 'second room re-synced')
})

test('profileSync: a room closing as it publishes is not an error', async (t) => {
  const exts = [sync('profile')]
  const errors = []
  const me = await openCero(t, await buildSpec(t, 'ps-closing', base, exts), {
    onerror: (err) => errors.push(err)
  })
  await set(me.profile, { name: 'jb', avatar: 'a.png' })
  const room = await open(me.room, { name: null })
  await waitUntil(async () => (await get(room.members, me.identity.id)).data?.avatar === 'a.png')

  let entered, release, settled
  const held = new Promise((resolve) => (entered = resolve))
  const gate = new Promise((resolve) => (release = resolve))
  const done = new Promise((resolve) => (settled = resolve))
  const write = room.database.write.bind(room.database)
  room.database.write = async (...args) => {
    entered()
    await gate
    try {
      return await write(...args)
    } finally {
      settled()
    }
  }
  await set(me.profile, { name: 'jb', avatar: 'b.png' })
  await held
  await room.close()
  release()
  await done
  // the rejection runs out in microtasks: a macrotask later it reached onerror or not
  await new Promise((resolve) => setTimeout(resolve, 0))
  t.alike(errors, [], 'nothing reaches onerror')
})

test('profileSync: a t.file avatar lands in the room and resolves there for every member', async (t) => {
  const { host, joiner } = await openTwo(t, await buildSpec(t, 'ps-file', fileSchema, fileSync))
  const room = await open(host.room, { name: null })
  const joined = await open(joiner.room, { invite: await cero.invite(room, { role: 'member' }) })

  const avatar = b4a.from('host-avatar')
  const { data: file } = await put(host.files, { data: avatar, type: 'image/png' })
  await set(host.profile, { name: 'jb', avatar: file.id })

  const onHost = await waitUntil(
    async () => (await get(room.members, host.identity.id)).data?.avatar
  )
  t.alike(await bytesOf(onHost), avatar, 'the member row resolves in the room')
  const onJoiner = await waitUntil(async () => {
    const { data } = await get(joined.members, host.identity.id)
    return data?.avatar && (await bytesOf(data.avatar))
  })
  t.alike(onJoiner, avatar, 'and for another member of it')
})

test("profileSync: a reader's name reaches the room when her avatar is a file", async (t) => {
  const { host, joiner } = await openTwo(
    t,
    await buildSpec(t, 'ps-reader-file', fileSchema, fileSync)
  )
  const room = await open(host.room, { name: null })
  await open(joiner.room, { invite: await cero.invite(room, { role: 'reader', ttl: 60_000 }) })
  await waitForConnection(host.device.network)
  await waitForConnection(joiner.device.network)

  const { data: file } = await put(joiner.files, { data: b4a.from('avatar'), type: 'image/png' })
  await set(joiner.profile, { name: 'reader', avatar: file.id })

  const m = await waitUntil(async () => {
    const { data } = await get(room.members, joiner.identity.id)
    return data?.name === 'reader' ? data : null
  })
  t.is(m.avatar, null, 'a file is a write she has no seat for')
})

test('profileSync: a room closed here opens again when no device online holds the file its telling copies', async (t) => {
  const errors = []
  const built = await buildSpec(t, 'ps-unserved', fileSchema, fileSync)
  const me = await openCero(t, built, { maxIdleOpen: 0, onerror: (err) => errors.push(err.code) })
  const room = await open(me.room, { name: null })
  await cero.close(room)
  const { data: file } = await put(me.files, { data: b4a.from('avatar'), type: 'image/png' })
  const { blobId } = decodeId(file.id)
  // as when another device of hers put the file and went offline
  const blobs = await me.files.store._writing()
  await blobs.hyperblobs.core.clear(blobId.blockOffset, blobId.blockOffset + blobId.blockLength)
  const limit = WAITS.file
  WAITS.file = 50
  t.teardown(() => {
    WAITS.file = limit
  })
  await set(me.profile, { name: 'jb', avatar: file.id })
  await waitUntil(() => errors.includes('TIMEOUT'))
  const again = await open(me.room, { id: room.id })
  t.is(again.id, room.id, 'open, once the copy gave up')
  t.ok(errors.includes('TIMEOUT'), 'which the app hears of')
})

test('profileSync: a file avatar set to null is cleared in the room for every member', async (t) => {
  const { host, joiner } = await openTwo(t, await buildSpec(t, 'ps-clear', fileSchema, fileSync))
  const room = await open(host.room, { name: null })
  const joined = await open(joiner.room, { invite: await cero.invite(room, { role: 'member' }) })
  const { data: file } = await put(host.files, { data: b4a.from('avatar'), type: 'image/png' })
  await set(host.profile, { name: 'jb', avatar: file.id })
  await waitUntil(async () => (await get(joined.members, host.identity.id)).data?.avatar)

  await set(host.profile, { avatar: null })
  const m = await waitUntil(async () => {
    const { data } = await get(joined.members, host.identity.id)
    return data.avatar === null ? data : null
  })
  t.is(m.name, 'jb', 'her name stays')
  t.is((await get(host.profile)).data.avatar, null, 'and her profile has none')
})

// ─── handleSync ─────────────────────────────────────────────────────────

test('handleSync: extends the handle builtin with avatar', async (t) => {
  const exts = [sync('handles')]
  const { dir } = await buildSpec(t, 'his-schema', handleSchema, exts)
  const { schema: types } = JSON.parse(
    await fs.readFile(join(dir, 'main/schema/schema.json'), 'utf-8')
  )
  const handle = types.find((x) => x.name === 'handle')
  t.ok(
    handle.fields.find((f) => f.name === 'avatar'),
    'avatar added to the handle builtin'
  )
})

test('handleSync: mirrors a handle profile onto its handles row', async (t) => {
  const exts = [sync('handles')]
  const me = await openCero(t, await buildSpec(t, 'his-solo', handleSchema, exts))

  const room = await open(me.room, { name: null })
  await set(room.profile, { name: 'general', avatar: 'pic.png' })

  const row = await waitUntil(async () => {
    const { data } = await get(me.room)
    const r = data.find((h) => h.id === room.id)
    return r?.avatar === 'pic.png' ? r : null
  })
  t.is(row.name, 'general', 'name on the handles row')
  t.is(row.avatar, 'pic.png', 'avatar on the handles row')
})

test('handleSync: a joiner handles row gets named from the handle profile', async (t) => {
  const exts = [sync('handles')]
  const { host, joiner } = await openTwo(t, await buildSpec(t, 'his-join', handleSchema, exts))

  const room = await open(host.room, { name: null })
  await set(room.profile, { name: 'general' })
  const invite = await cero.invite(room, { role: 'member', ttl: 60_000 })
  await open(joiner.room, { invite })
  await waitForConnection(host.device.network)
  await waitForConnection(joiner.device.network)

  const row = await waitUntil(async () => {
    const { data } = await get(joiner.room)
    return data[0]?.name === 'general' ? data[0] : null
  })
  t.is(row.name, 'general', 'joiner sees the handle named — no core waitForProfileName')
})

test('handleSync: a profile wider than the mirrored set still mirrors', async (t) => {
  const exts = [handleTopic]
  const me = await openCero(t, await buildSpec(t, 'his-wide', handleWideSchema, exts))

  const room = await open(me.room, { name: null })
  await set(room.profile, { name: 'general', topic: 'open', motto: 'be kind' })

  const row = await waitUntil(async () => {
    const { data } = await get(me.room)
    const r = data.find((h) => h.id === room.id)
    return r?.topic === 'open' ? r : null
  })
  t.is(row.name, 'general', 'name mirrored')
  t.is(row.topic, 'open', 'declared field mirrored')
  t.absent(row.motto, 'undeclared field not pushed onto the row')
})

test('handleSync: a handle without a profile is left untouched', async (t) => {
  const exts = [sync('handles')]
  // `base.room` declares no profile — there is nothing to mirror.
  const me = await openCero(t, await buildSpec(t, 'his-no-profile', base, exts))

  const room = await open(me.room, { name: 'general' })
  await put(room.messages, { text: 'ok' })

  const row = await waitUntil(async () => {
    const { data } = await get(me.room)
    return data.find((h) => h.id === room.id) || null
  })
  t.absent(row.avatar, 'extension never wrote — handle has no profile')
})

test('handleSync: seeds the handle name from the open name', async (t) => {
  const exts = [sync('handles')]
  const me = await openCero(t, await buildSpec(t, 'his-seed', handleSchema, exts))

  const room = await open(me.room, { name: 'general' })
  const row = await waitUntil(async () => {
    const { data } = await get(me.room)
    const r = data.find((h) => h.id === room.id)
    return r?.name === 'general' ? r : null
  })
  t.is(row.name, 'general', 'handles row seeded from the open name')
  t.is(room.name, 'general', 'in-memory handle name set too')
})

test('handleSync: an avatar edit re-syncs onto the handles row', async (t) => {
  const exts = [sync('handles')]
  const me = await openCero(t, await buildSpec(t, 'his-avatar', handleSchema, exts))

  const room = await open(me.room, { name: null })
  const avatarOf = (want) =>
    waitUntil(async () => {
      const { data } = await get(me.room)
      const r = data.find((h) => h.id === room.id)
      return r?.avatar === want ? r : null
    })

  await set(room.profile, { name: 'general', avatar: 'a.png' })
  await avatarOf('a.png')

  await set(room.profile, { name: 'general', avatar: 'b.png' })
  const row = await avatarOf('b.png')
  t.is(row.avatar, 'b.png', 'edit re-synced to the handles row')
})

test('handleSync: a handle closed and opened again still syncs onto the handles row', async (t) => {
  const exts = [sync('handles')]
  const me = await openCero(t, await buildSpec(t, 'his-reopen', handleSchema, exts))

  const room = await open(me.room, { name: null })
  const avatarOf = (want) =>
    waitUntil(async () => {
      const { data } = await get(me.room)
      const r = data.find((h) => h.id === room.id)
      return r?.avatar === want ? r : null
    })

  await set(room.profile, { name: 'general', avatar: 'a.png' })
  await avatarOf('a.png')

  await room.close()
  const again = await open(me.room, { id: room.id })
  t.is(again, room, 'kept open meanwhile')
  await set(again.profile, { name: 'general', avatar: 'b.png' })
  const row = await avatarOf('b.png')
  t.is(row.avatar, 'b.png', 'an edit after the reopen synced to the handles row')
})

test('handleSync: a t.file room avatar lands in the handles list and resolves there', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'his-file', fileSchema, fileSync))
  const room = await open(me.room, { name: null })
  const avatar = b4a.from('room-avatar')
  const { data: file } = await put(room.files, { data: avatar, type: 'image/png' })
  await set(room.profile, { name: 'general', avatar: file.id })

  const row = await waitUntil(async () => (await get(me.handles, room.id)).data?.avatar)
  await room.close()
  t.alike(await bytesOf(row), avatar, 'the handles row resolves with the room closed')
})

// SKIP: blocked by an upstream autobee 1.0.9 bug. Two handles syncing their
// profile names fire two concurrent local appends to `me.handles`, which under a
// live swarm strands one in autobee's apply pipeline (the view never converges).
// Minimal repro filed against autobee (test/concurrent-append-crash.js). Re-enable
// once autobee ships a fix.
test.skip('handleSync: multiple handles are named independently', async (t) => {
  const exts = [sync('handles')]
  const me = await openCero(t, await buildSpec(t, 'his-many', handleSchema, exts))

  const roomA = await open(me.room, { name: null })
  const roomB = await open(me.room, { name: null })
  await set(roomA.profile, { name: 'alpha' })
  await set(roomB.profile, { name: 'beta' })

  const named = await waitUntil(async () => {
    const { data } = await get(me.room)
    const a = data.find((h) => h.id === roomA.id)
    const b = data.find((h) => h.id === roomB.id)
    return a?.name === 'alpha' && b?.name === 'beta' ? { a, b } : null
  })
  t.is(named.a.name, 'alpha')
  t.is(named.b.name, 'beta')
})

test('handleSync: syncs custom fields', async (t) => {
  const exts = [handleTopic]
  const me = await openCero(t, await buildSpec(t, 'his-custom', handleTopicSchema, exts))

  const room = await open(me.room, { name: null })
  await set(room.profile, { name: 'general', topic: 'open' })

  const row = await waitUntil(async () => {
    const { data } = await get(me.room)
    const r = data.find((h) => h.id === room.id)
    return r?.topic === 'open' ? r : null
  })
  t.is(row.name, 'general', 'name still synced')
  t.is(row.topic, 'open', 'custom field synced to the handles row')
})

// ─── disposers ──────────────────────────────────────────────────────────────

async function openManual(t, { spec, extensions }) {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, extensions })
  t.teardown(() => me.close().catch(() => {}), { order: 5 })
  return me
}

// a field the profile never set reads back null from the room: the same profile again is no change, and writes
// nothing, as every open and every replicated edit mirrors it

// ─── watch ownership: auto-cleanup on close ──────────────────────────────────

test('watch: a data-ref stream is destroyed when its handle closes', async (t) => {
  const me = await openManual(t, await buildSpec(t, 'own-data'))
  const stream = watch(me.notes)
  t.absent(stream.destroyed, 'live before close')
  await me.close()
  t.ok(await waitUntil(() => stream.destroyed), 'destroyed on close — no manual cleanup')
})

test('watch: a handle-ref stream is destroyed when its handle closes', async (t) => {
  const me = await openManual(t, await buildSpec(t, 'own-handle'))
  const stream = watch(me.room)
  t.absent(stream.destroyed)
  await me.close()
  t.ok(await waitUntil(() => stream.destroyed), 'handle-list watch cleaned on close')
})

test('watch: a child stream dies with the child, not the root', async (t) => {
  const me = await openCero(t, await buildSpec(t, 'own-child'))
  const room = await open(me.room, { name: null })
  const stream = watch(room.messages)
  t.absent(stream.destroyed)
  await room.close()
  t.ok(await waitUntil(() => stream.destroyed), 'child watch destroyed on child close')
})

test('watch: closing the root cascades and destroys child streams', async (t) => {
  const me = await openManual(t, await buildSpec(t, 'own-cascade'))
  const room = await open(me.room, { name: null })
  const stream = watch(room.messages)
  await me.close()
  t.ok(await waitUntil(() => stream.destroyed), 'root close → child close → watch destroyed')
})

test('watch: destroying manually de-registers — close does not double-destroy', async (t) => {
  const me = await openManual(t, await buildSpec(t, 'own-manual'))
  const owned = me._owned.size
  const stream = watch(me.notes)
  stream.destroy()
  await waitUntil(() => stream.destroyed)
  t.is(me._owned.size, owned, 'manual destroy removed it from the owned set')
  await me.close()
  t.pass('manual destroy then close is safe')
})

test('watch: open/close churn does not accumulate owned streams', async (t) => {
  const me = await openManual(t, await buildSpec(t, 'own-churn'))
  const owned = me._owned.size
  const streams = []
  for (let i = 0; i < 20; i++) {
    const room = await open(me.room, { name: null })
    streams.push(watch(room.messages))
    await room.close()
  }
  t.ok(
    await waitUntil(() => streams.every((s) => s.destroyed)),
    'every child watch destroyed on its own close'
  )
  t.is(me._owned.size, owned, 'root owns nothing — no per-room leak')
})

test('own(): ties an arbitrary destroyable to the handle close', async (t) => {
  const me = await openManual(t, await buildSpec(t, 'own-custom'))
  let destroyed = false
  me.own({ destroy: () => (destroyed = true) })
  await me.close()
  t.ok(destroyed, 'own() destroyed the resource on close')
})

test('own(): destroys immediately when the handle is already closed', async (t) => {
  const me = await openManual(t, await buildSpec(t, 'own-late'))
  await me.close()
  let destroyed = false
  me.own({ destroy: () => (destroyed = true) })
  t.ok(destroyed, 'own() after close destroys right away')
})

// ─── signal: scope-bound cleanup ─────────────────────────────────────────────

test('signal: me.signal aborts when the handle closes', async (t) => {
  const me = await openManual(t, await buildSpec(t, 'sig-close'))
  const { signal } = me
  t.absent(signal.aborted, 'live before close')
  await me.close()
  t.ok(signal.aborted, 'aborted on close')
})

test('signal: me.signal works without a global AbortController (Bare)', async (t) => {
  if (globalThis.Bare) t.absent(globalThis.AbortController, 'Bare has no global to lean on')
  const me = await openManual(t, await buildSpec(t, 'sig-bare'))
  const { signal } = me
  t.ok(signal && typeof signal.addEventListener === 'function', 'built without the global')
  t.absent(signal.aborted, 'live before close')
  await me.close()
  t.ok(signal.aborted, 'aborts on close')
})

test('signal: after(ref, fn, { signal }) stops firing on abort', async (t) => {
  const me = await openManual(t, await buildSpec(t, 'sig-after'))
  const ctrl = new AbortController()
  let hits = 0
  hook(me.profile, { after: () => hits++ }, { signal: ctrl.signal })

  await set(me.profile, { name: 'a' })
  t.is(hits, 2)
  ctrl.abort()
  await set(me.profile, { name: 'b' })
  t.is(hits, 2, 'unsubscribed on abort')
})

test('signal: before(ref, fn, { signal }) stops refusing on abort', async (t) => {
  const me = await openManual(t, await buildSpec(t, 'sig-before'))
  const ctrl = new AbortController()
  hook(
    me.notes,
    { before: (c) => (c.row.text === 'no' ? false : undefined) },
    { signal: ctrl.signal }
  )

  await t.exception(() => put(me.notes, { text: 'no' }), /refused by hook/)
  let { data } = await get(me.notes)
  t.is(data.length, 0, 'rule active')

  ctrl.abort()
  await put(me.notes, { text: 'no' })
  ;({ data } = await get(me.notes))
  t.is(data.length, 1, 'rule removed on abort')
})

test('signal: watch(ref, q, { signal }) destroys on abort without closing the handle', async (t) => {
  const me = await openManual(t, await buildSpec(t, 'sig-watch'))
  const ctrl = new AbortController()
  const stream = watch(me.notes, null, { signal: ctrl.signal })
  t.absent(stream.destroyed)

  ctrl.abort()
  t.ok(
    await waitUntil(() => stream.destroyed),
    'destroyed on abort — the long-lived handle stays open'
  )
  t.absent(me.closed, 'handle stayed open')
})

test('signal: an already-aborted signal cleans up immediately', async (t) => {
  const me = await openManual(t, await buildSpec(t, 'sig-pre'))
  const ctrl = new AbortController()
  ctrl.abort()
  const stream = watch(me.notes, null, { signal: ctrl.signal })
  t.ok(await waitUntil(() => stream.destroyed), 'destroyed right away')
})

test('signal: a pre-aborted signal tears down after/before immediately', async (t) => {
  const me = await openManual(t, await buildSpec(t, 'sig-pre-ops'))
  const ctrl = new AbortController()
  ctrl.abort()

  hook(me.profile, { after: () => t.fail('after fired') }, { signal: ctrl.signal })
  await set(me.profile, { name: 'x' })
  t.pass('after never fired')

  hook(me.notes, { before: () => false }, { signal: ctrl.signal })
  await put(me.notes, { text: 'kept' })
  const { data } = await get(me.notes)
  t.is(data.length, 1, 'before rule never applied')
})
