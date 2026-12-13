import test from 'brittle'
import fs from 'fs'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import b4a from 'b4a'
import { encode, createNotification } from 'blind-push'
import { STATUS, cero, t } from '../../src/index.js'
import { build } from '../../src/build/index.js'
import * as push from '../../src/push/index.js'
import { get, put, set, open, close, invite } from '../../src/operators/index.js'
import { sync, calls } from '../../src/extensions/index.js'
import { makeTestnet, waitFor } from '../utils.js'

// the release before this one: with none installed these tests are skipped
const here = path.dirname(fileURLToPath(import.meta.url))
const marker = path.join(here, '../fixtures/.compat/previous.json')
const prior = fs.existsSync(marker) ? JSON.parse(fs.readFileSync(marker, 'utf-8')) : null
const skip = !prior

// the same schema, declared with each release's own builders
const define = ({ t }) => ({
  profile: t.single({ name: t.string }),
  notes: t.collection({ text: t.string }),
  room: { messages: t.collection({ text: t.string }) }
})

// a spec resolves Cero from where it is built: the old one inside the old install
let loaded = null
async function previous() {
  if (loaded) return loaded
  const from = (...parts) => import(pathToFileURL(path.join(...parts)).href)
  const pkg = path.join(prior.root, 'node_modules/@cero-base/cero/src')
  const old = await from(pkg, 'index.js')
  const [before, now] = [
    path.join(prior.root, 'spec-now'),
    path.join(here, '../fixtures/compat-spec')
  ]
  for (const dir of [before, now]) await fs.promises.rm(dir, { recursive: true, force: true })
  await (await from(pkg, 'build/index.js')).build(before, define(old))
  await build(now, define({ t: cero.t }))
  const [was, is] = [await from(before, 'index.js'), await from(now, 'index.js')]
  loaded = { old, before: was.spec, now: is.spec }
  return loaded
}

test(
  'a folder the release before wrote opens here: you, your rows, your shared contexts, and it takes a write',
  { skip },
  async (t) => {
    const { old, before, now } = await previous()
    const testnet = await makeTestnet(t)
    const opts = { bootstrap: testnet.bootstrap }
    const dir = await t.tmp()

    const was = await old.cero(dir, before, opts)
    await old.set(was.profile, { name: 'from ' + prior.version })
    await old.put(was.notes, { text: 'kept' })
    const theirs = await old.open(was.room, { name: 'r' })
    await old.put(theirs.messages, { text: 'first' })
    const { id } = was
    await was.close()

    const me = await cero(dir, now, opts)
    t.is(me.id, id, 'you')
    t.is((await get(me.profile)).data.name, 'from ' + prior.version, 'your profile')
    const {
      data: [note]
    } = await get(me.notes)
    t.is(note.text, 'kept')
    t.is(note.updatedBy, id)
    t.ok(note.createdBy === null || note.createdBy === id)
    const { data: updated } = await set(me.notes, { id: note.id, text: 'updated' })
    t.is(updated.createdBy, note.createdBy, 'an edit does not backfill a missing creator')
    t.is(updated.createdAt, note.createdAt)
    t.is(updated.index, note.index)
    t.alike(
      (await get(me.room)).data.map((row) => row.id),
      [theirs.id],
      'your shared contexts, listed'
    )
    const room = await open(me.room, { id: theirs.id })
    t.is((await get(room.messages)).data.length, 1, 'one of them, and its rows')
    await put(room.messages, { text: 'second' })
    await set(me.profile, { name: 'here' })
    t.is((await get(room.messages)).data.length, 2, 'and it takes a write')
    t.is((await get(room.status)).data.behind, 0, 'with nothing skipped')
    await close(me)
  }
)

test('a shared context the release before left stays gone here', { skip }, async (t) => {
  const { old, before, now } = await previous()
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const dir = await t.tmp()
  const was = await old.cero(dir, before, opts)
  const kept = await old.open(was.room, { name: 'kept' })
  const gone = await old.open(was.room, { name: 'gone' })
  await old.leave(gone)
  await was.close()

  const me = await cero(dir, now, opts)
  t.alike(
    (await get(me.room)).data.map((row) => row.id),
    [kept.id],
    'only the one it kept is listed'
  )
  const { data: row } = await get(me.handles, gone.id)
  t.not(row?.status ?? 'gone', STATUS.IN, 'and the one it left is not back in')
  await close(me)
})

test(
  'this and the release before in one shared context: each reads what the other writes, invited either way, and the older one upgrades in place',
  { skip },
  async (t) => {
    const { old, before, now } = await previous()
    const testnet = await makeTestnet(t)
    const opts = { bootstrap: testnet.bootstrap }
    const theirDir = await t.tmp()
    const them = await old.cero(theirDir, before, opts)
    const me = await cero(await t.tmp(), now, opts)
    const theirs = await old.open(them.room, { name: 'theirs' })
    const mine = await open(me.room, { invite: await old.invite(theirs) })
    const { data: oldRow } = await old.put(theirs.messages, { text: 'from before' })
    await put(mine.messages, { text: 'from now' })
    await waitFor(async () => (await get(mine.messages)).data.length === 2)
    await waitFor(async () => (await old.get(theirs.messages)).data.length === 2)
    const { data: beforeEdit } = await get(mine.messages, oldRow.id)
    t.is(beforeEdit.createdBy, them.id, 'replaying the original signed insert recovers its author')
    const { data: edited } = await set(mine.messages, { id: oldRow.id, text: 'from both' })
    t.is(edited.createdBy, them.id)
    t.is(edited.updatedBy, me.id)
    await waitFor(
      async () => (await old.get(theirs.messages, oldRow.id)).data?.text === 'from both'
    )
    t.is((await get(mine.status)).data.behind, 0, 'this one skips nothing')
    t.is((await old.get(theirs.status)).data.behind, 0, 'the older one neither')

    const hosted = await open(me.room, { name: 'hosted here' })
    const joined = await old.open(them.room, await invite(hosted))
    await put(hosted.messages, { text: 'welcome' })
    await waitFor(async () => (await old.get(joined.messages)).data.length === 1)
    t.pass('and the older one joins what this one made')

    await them.close()
    const upgraded = await cero(theirDir, now, opts)
    const room = await open(upgraded.room, { id: theirs.id })
    t.is((await get(room.messages)).data.length, 2, 'upgraded, its device keeps the shared context')
    const { data: restored } = await get(room.messages, oldRow.id)
    t.is(restored.updatedBy, me.id)
    t.ok(
      restored.createdBy === null || restored.createdBy === them.id,
      'never infer a creator from the last editor'
    )
    t.is(restored.text, 'from both')
    await put(room.messages, { text: 'after' })
    await waitFor(async () => (await get(mine.messages)).data.length === 3)
    t.pass('and still syncs')
    await close(upgraded)
    await close(me)
  }
)

test(
  'a push about a folder the release before wrote reads here: from the folder before it is opened, in the app, and once it closed',
  { skip },
  async (t) => {
    const { old, before, now } = await previous()
    const testnet = await makeTestnet(t)
    const opts = { bootstrap: testnet.bootstrap }
    const dir = await t.tmp()
    const was = await old.cero(dir, before, opts)
    const theirs = await old.open(was.room, { name: 'r' })
    await old.put(theirs.messages, { text: 'first' })
    const about = { roomKey: theirs.database.key, extra: b4a.from('messages') }
    const payload = encode(await createNotification(theirs.database.bee.local, about))
    await was.close()

    const read = async () => (await push.receive(dir, now, payload))?.row?.text
    t.is(await read(), 'first', 'before this one opened it: from the row the release kept')
    const me = await cero(dir, now, opts)
    t.is((await push.verify(me, payload))?.row?.text, 'first', 'in the app')
    t.is(await read(), 'first', 'beside the app')
    await close(me)
    t.is(await read(), 'first', 'and once it closed')
  }
)

// the app on the release before, with calls, and the same app shipped and rebuilt on this one
async function withCalls() {
  const from = (...parts) => import(pathToFileURL(path.join(...parts)).href)
  const pkg = path.join(prior.root, 'node_modules/@cero-base/cero/src')
  const [old, was] = [await from(pkg, 'index.js'), await from(pkg, 'extensions/index.js')]
  const extensions = {
    old: [was.profileSync(), was.handleSync(), was.calls()],
    now: [sync('profile'), sync('handles'), calls()]
  }
  const [before, now] = [
    path.join(prior.root, 'spec-now-calls'),
    path.join(here, '../fixtures/compat-calls-spec')
  ]
  for (const dir of [before, now]) await fs.promises.rm(dir, { recursive: true, force: true })
  await (
    await from(pkg, 'build/index.js')
  ).build(before, define(old), { extensions: extensions.old })
  await fs.promises.cp(before, now, { recursive: true })
  await build(now, define({ t }), { extensions: extensions.now })
  const [built, shipped] = [await from(before, 'index.js'), await from(now, 'index.js')]
  return { old, extensions, before: built.spec, shipped: shipped.spec }
}

test(
  'this release dials where the release before hosts, and neither reports an error',
  { skip },
  async (t) => {
    const { old, extensions, before, shipped } = await withCalls()
    const testnet = await makeTestnet(t)
    const [theirErrors, errors] = [[], []]
    const opts = (list, heard) => ({
      bootstrap: testnet.bootstrap,
      extensions: list,
      onerror: (err) => heard.push(err.message)
    })
    const them = await old.cero(await t.tmp(), before, opts(extensions.old, theirErrors))
    t.teardown(() => them.close().catch(() => {}), { order: 5 })
    const me = await cero(await t.tmp(), shipped, opts(extensions.now, errors))
    t.teardown(() => me.close().catch(() => {}), { order: 5 })
    const theirs = await old.open(them.room, { name: 'shared' })
    const mine = await open(me.room, { invite: await old.invite(theirs) })
    await waitFor(() => mine.database.writable)
    await old.put(theirs.messages, { text: 'before' })
    await waitFor(async () => (await get(mine.messages)).data.length === 1)

    const one = await cero.calls.dial(mine)
    const two = await old.dial(theirs)
    const [seen] = await waitFor(async () => {
      const { data } = await get(one.peers)
      return data.length === 1 && data[0].status === STATUS.CONNECTED && data
    })
    t.is(seen.memberId, them.id, 'this release sees the one before on line.peers')
    t.is(seen.level, 0, 'and reads 0 for it, as that release says no level')
    // a level the channel of the release before does not know: it ignores it, and reports nothing
    one.say(2)
    const [back] = await waitFor(async () => {
      const { data } = await old.get(two.peers)
      return data.length === 1 && data
    })
    t.is(back.member, me.id, 'and the other way')
    const { data: rows } = await get(mine.participants)
    t.is(new Set(rows.map((row) => row.callId)).size, 1, 'both on one call')

    await put(mine.messages, { text: 'from now' })
    await old.put(theirs.messages, { text: 'from before' })
    await waitFor(async () => (await get(mine.messages)).data.length === 3)
    await waitFor(async () => (await old.get(theirs.messages)).data.length === 3)
    t.pass('messages still sync both ways')
    t.is((await old.get(theirs.status)).data.behind, 0, 'the release before skips nothing')
    t.alike(theirErrors, [], 'the release before reports nothing')
    t.alike(errors, [], 'nor does this one')
  }
)
