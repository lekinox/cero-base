import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import EventEmitter from 'events'
import { follow } from '../../src/extensions/sync.js'
import { cero } from '../../src/index.js'
import {
  close,
  get,
  set,
  put,
  open,
  invite,
  suspend,
  resume,
  watch
} from '../../src/operators/index.js'
import { test, joined, waitFor, makeTestnet, spec } from '../utils.js'
import * as fields from '../fixtures/fields.js'
import { fetch } from '../../../core/test/helpers/index.js'

test('profile sync: your name and avatar reach your member row in each room, as they change', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)
  const his = async () => (await get(room.members, bob.identity.id)).data

  await set(bob.profile, { name: 'Bob', avatar: 'b.png' })
  await waitFor(async () => (await his())?.name === 'Bob')
  t.is((await his()).avatar, 'b.png', 'the others see it in the room')
  await set(bob.profile, { name: 'Robert', avatar: 'b.png' })
  await waitFor(async () => (await his()).name === 'Robert')
  t.pass('and see it change')

  const { updatedAt } = await his()
  await close(theirs)
  const again = await open(bob.team, { id: room.id })
  await put(again.messages, { text: 'back' })
  await waitFor(async () => (await get(room.messages)).data.length === 1)
  t.is((await his()).updatedAt, updatedAt, 'a room opened again with nothing new writes nothing')
  await close(bob)
  await close(alice)
})

test('profile sync: the same profile mirrored again writes nothing, a field it never set included', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)
  const his = async () => (await get(room.members, bob.identity.id)).data

  await set(bob.profile, { name: 'Bob' })
  await waitFor(async () => (await his())?.name === 'Bob')
  const { updatedAt } = await his()
  await close(theirs)
  const again = await open(bob.team, { id: room.id })
  await put(again.messages, { text: 'back' })
  await waitFor(async () => (await get(room.messages)).data.length === 1)
  t.is((await his()).updatedAt, updatedAt, 'his row is as it was')
  await close(bob)
  await close(alice)
})

test('profile sync skips a removed member and resumes on a fresh invite', async (t) => {
  const errors = []
  const { alice, bob, room, theirs } = await joined(t, {
    onerror: (err) => errors.push(err.message)
  })
  t.teardown(() => Promise.all([close(bob), close(alice)]))
  const id = bob.identity.id
  const his = async (ctx) => (await get(ctx.members, id)).data
  await set(bob.profile, { name: 'Bob' })
  await waitFor(async () => (await his(room))?.name === 'Bob')
  await cero.del(room.members, id)
  await waitFor(async () => (await his(theirs))?.status === cero.STATUS.REMOVED)
  await set(bob.profile, { name: 'Robert' })
  const profile = bob.device.options.extensions.find((ext) => ext.name === 'profile-sync')
  t.is(await profile.mirror.write(theirs), false)
  await close(theirs)
  await open(bob.team, { invite: await invite(room) })
  await waitFor(async () => (await his(room))?.name === 'Robert')
  t.alike(errors, [])
})

test('profile sync: a rename still reaching a room closed here when you close reports nothing', async (t) => {
  const { bootstrap } = await makeTestnet(t)
  const errors = []
  const onerror = (err) => errors.push(err.code)
  const me = await cero(await t.tmp(), spec, { bootstrap, handles: { idle: 0 }, onerror })
  const room = await open(me.team, { name: 'r' })
  await put(room.messages, { text: 'x' })
  await close(room)
  // the rename's write to the closed room waits until your close began
  const profile = me.device.options.extensions.find((ext) => ext.name === 'profile-sync')
  const { write } = profile.mirror
  const reached = Promise.withResolvers()
  const closing = Promise.withResolvers()
  profile.mirror.write = async (ctx) => {
    reached.resolve()
    await closing.promise
    return write(ctx)
  }
  await set(me.profile, { name: 'ann' })
  await reached.promise
  const closed = close(me)
  closing.resolve()
  await closed
  t.alike(errors, [])
})

test('shared sync: a room is named for everyone in it, and a new name reaches each list', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)
  t.teardown(() => Promise.all([close(bob), close(alice)]))

  await listed(bob, theirs, 'Builders')
  t.pass('a member who joined lists it by the name it was made with')
  await set(room.profile, { name: 'Makers', avatar: 'm.png' })
  const [local, remote] = await Promise.all([
    listed(alice, room, 'Makers'),
    listed(bob, theirs, 'Makers')
  ])
  t.is(remote.avatar, 'm.png', 'the new name and avatar reached his list')
  t.is(local.avatar, 'm.png', 'and hers')

  function listed(me, ctx, name) {
    return waitFor(async () => {
      const { data } = await get(me.handles, ctx.id)
      return data?.name === name && data
    })
  }
})

test('setup(me): once for you, an object or a bare function; what it gives back runs at your close; a throw fails the start', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const seen = []
  const extensions = [
    { setup: (me) => seen.push(me) },
    async (me) => {
      seen.push(me)
      return () => seen.push('stopped')
    }
  ]
  const me = await cero(await t.tmp(), spec, { ...opts, extensions })
  await open(me.team, { name: 'Builders' })
  t.alike(seen, [me, me], 'each once, with you, however many shared contexts open')
  await close(me)
  t.is(seen.at(-1), 'stopped')

  const dir = await t.tmp()
  const stopped = []
  const broken = [
    () => () => stopped.push('the one before'),
    () => Promise.reject(new Error('boom'))
  ]
  await t.exception(cero(dir, spec, { ...opts, extensions: broken }), /boom/)
  t.alike(stopped, ['the one before'], 'what was set up before it is stopped')
  await close(await cero(dir, spec, opts))
})

test('setup(me) begins before you open: what it calls waits for the open, on a new identity too', async (t) => {
  const testnet = await makeTestnet(t)
  const said = []
  const texts = []
  const setup = async (me) => {
    said.push('begun, database open: ' + me.database.opened)
    const stream = watch(me.messages)
    stream.on('data', ({ data }) => texts.push(...data.map((row) => row.text)))
    await put(me.messages, { text: 'from setup' })
    said.push('written, database open: ' + me.database.opened)
    return () => stream.destroy()
  }
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, extensions: [setup] })

  const order = ['begun, database open: false', 'written, database open: true']
  t.alike(said, order, 'and cero() waited for it')
  t.is((await get(me.messages)).data[0].text, 'from setup')
  await waitFor(() => texts.includes('from setup'))
  t.pass('a watch begun before the open reads once you are open')
  await close(me)
})

test('what a setup gives back is held: it sleeps before your device and wakes after it, and closes at your close', async (t) => {
  const testnet = await makeTestnet(t)
  const said = []
  let me = null
  const say = (moment) => () => said.push(moment + (me.device.network.suspended ? ', asleep' : ''))
  const part = { suspend: say('suspend'), resume: say('resume'), close: say('close') }
  const extensions = [() => part, (you) => you]
  me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap, extensions })

  await suspend(me)
  await suspend(me)
  t.ok(me.device.network.suspended)
  await resume(me)
  t.alike(said, ['suspend', 'resume'], 'each once, with the network up')
  await close(me)
  t.is(said.at(-1), 'close', 'and one that gave back you yourself holds nothing')
})

test('an extension sets up on each room as it opens, and tears down before it closes, while it can write', async (t) => {
  const seen = []
  const probe = {
    open(ctx) {
      seen.push('setup')
      return async () => {
        await ctx.database.put('notes', { text: 'last words' })
        seen.push('teardown')
      }
    }
  }
  const { alice, bob, room } = await joined(t, { extensions: [probe], handles: { idle: 0 } })
  t.ok(seen.includes('setup'), 'set up on each room it opens')
  const id = room.id
  await close(room)
  t.is(seen.at(-1), 'teardown', 'torn down as it closed, and its write landed')
  const again = await open(alice.team, { id })
  t.is((await get(again.notes)).data[0].text, 'last words')
  await close(bob)
  await close(alice)
})

test('sync fields: what an app names beside the name is mirrored, in a shared context and on each list', async (t) => {
  const { spec: built } = await import('../fixtures/fields-spec/index.js')
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap, ...fields }
  const alice = await cero(await t.tmp(), built, opts)
  const bob = await cero(await t.tmp(), built, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const theirs = await open(bob.team, { invite: await invite(room) })

  await set(bob.profile, { name: 'Bob', bio: 'builds' })
  await waitFor(async () => (await get(room.members, bob.identity.id)).data?.bio === 'builds')
  t.pass('your field reaches your member row')
  await set(room.profile, { name: 'Makers', bio: 'a team' })
  await waitFor(async () => (await get(bob.handles, theirs.id)).data?.bio === 'a team')
  t.pass("and a shared context's reaches each list")
  await t.exception(
    () => set(bob.profile, { avatar: 'b.png' }),
    /avatar/,
    'the default field is replaced'
  )
  await close(bob)
  await close(alice)
})

test('sync fields: a field that is a file is copied into the shared context, once, so everyone there reads it', async (t) => {
  const { spec: built } = await import('../fixtures/fields-spec/index.js')
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap, ...fields }
  const alice = await cero(await t.tmp(), built, opts)
  const bob = await cero(await t.tmp(), built, opts)
  const room = await open(alice.team, { name: 'Builders' })
  await open(bob.team, { invite: await invite(room) })
  const his = async () => (await get(room.members, bob.identity.id)).data

  const data = Buffer.from('bob.png')
  const { data: file } = await put(bob.files, { data, type: 'image/png' })
  await set(bob.profile, { name: 'Bob', picture: file.id })
  await waitFor(async () => (await his())?.picture)
  const { picture } = await his()
  t.not(picture.id, file.id, 'a copy of its own, kept in the shared context')
  await waitFor(async () => {
    const res = await fetch(picture.url)
    return res.status === 200 && Buffer.from(await res.arrayBuffer()).equals(data)
  })
  t.pass('which her device serves')

  await set(bob.profile, { name: 'Robert', picture: file.id })
  await waitFor(async () => (await his()).name === 'Robert')
  t.is((await his()).picture.id, picture.id, 'mirrored again, it is the same copy')
  t.is((await get(room.files)).data.length, 1, 'and no second one was made')
  await close(bob)
  await close(alice)
})

test("sync fields: a reader's name reaches the shared context when a field of hers is a file, which she cannot add", async (t) => {
  const { spec: built } = await import('../fixtures/fields-spec/index.js')
  const testnet = await makeTestnet(t)
  const errors = []
  const opts = { bootstrap: testnet.bootstrap, ...fields, onerror: (err) => errors.push(err) }
  const alice = await cero(await t.tmp(), built, opts)
  const bob = await cero(await t.tmp(), built, opts)
  const { data: file } = await put(bob.files, { data: Buffer.from('bob.png'), type: 'image/png' })
  await set(bob.profile, { name: 'Bob', picture: file.id })
  const room = await open(alice.team, { name: 'Builders' })
  await open(bob.team, { invite: await invite(room, { role: 'reader' }) })

  await waitFor(async () => (await get(room.members, bob.identity.id)).data?.name === 'Bob')
  t.is((await get(room.members, bob.identity.id)).data.picture, null, 'by name, with no file')
  t.alike(errors, [], 'and nothing went wrong on the way')
  await close(bob)
  await close(alice)
})

test("profile sync: a reader's name reaches the room too", async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const bob = await cero(await t.tmp(), spec, opts)
  await set(bob.profile, { name: 'Bob' })
  const room = await open(alice.team, { name: 'Builders' })
  await open(bob.team, { invite: await invite(room, { role: 'reader' }) })
  await waitFor(async () => (await get(room.members, bob.identity.id)).data?.name === 'Bob')
  t.pass('she sees him by name')
  await close(bob)
  await close(alice)
})

test('follow: a step the close of its context cut short is no error, any other is', async (t) => {
  const errors = []
  const ctx = new EventEmitter()
  ctx.closing = null
  ctx.onerror = (err) => errors.push(err.message)
  const stream = new EventEmitter()
  stream.destroy = () => {}
  let step = null
  const ref = { name: 'profile', store: { refs: {}, watch: () => stream } }
  follow(ctx, ref, () => (step = Promise.reject(new Error('cut'))))
  await waitFor(() => stream.listenerCount('data'))
  const run = async () => {
    step = null
    stream.emit('data', { data: {} })
    await waitFor(() => step !== null)
    await step.catch(() => {})
  }

  await run()
  ctx.closing = Promise.resolve()
  await run()
  ctx.closing = null
  await run()
  t.alike(errors, ['cut', 'cut'], 'reported from an open context, never from a closing one')
})

test('shared-sync follows the profile a type declares: one that declares none opens as it is', async (t) => {
  const testnet = await makeTestnet(t)
  const errors = []
  const opts = { bootstrap: testnet.bootstrap, onerror: (err) => errors.push(err) }
  const me = await cero(await t.tmp(), spec, opts)
  const plain = await open(me.group, { name: 'no profile' })
  t.absent(plain.profile, 'no table was added to it')
  await put(plain.notes, { text: 'works' })
  t.is((await get(me.handles, plain.id)).data.name, 'no profile', 'named as it was opened')
  t.alike(errors, [], 'and nothing went wrong')
  await close(me)
})

test('a spec built with a list of extensions is launched with that list, or refused', async (t) => {
  const { spec: built } = await import('../fixtures/fields-spec/index.js')
  const testnet = await makeTestnet(t)
  const launch = cero(await t.tmp(), built, { bootstrap: testnet.bootstrap })
  await t.exception(launch, /extensions not in the spec/)
})

test('the extensions entry has what an extension module needs: each verb, flat and on its cero', async (t) => {
  const entry = await import('../../src/extensions/index.js')
  const main = await import('../../src/index.js')
  const verbs = Object.keys(main).filter((name) => name !== 'cero')
  const MAIN = ['derive', 'erase', 'peek', 'switch']
  t.alike(
    verbs.filter((name) => entry[name] !== main[name]),
    ['calls', ...MAIN],
    'the named calls export creates the extension'
  )
  t.alike(
    verbs.filter((name) => entry.cero[name] !== main[name]),
    MAIN,
    'and on cero'
  )
})

test('open waits for async extensions and gives back a failed room', async (t) => {
  const { bootstrap } = await makeTestnet(t)
  let count = 0
  let closed = 0
  const extensions = [
    {
      async open() {
        count++
        return () => closed++
      }
    },
    {
      async open() {
        if (count === 1) throw new Error('setup failed')
      }
    }
  ]
  const me = await cero(await t.tmp(), spec, { bootstrap, extensions, handles: { idle: 0 } })
  t.teardown(() => close(me))
  await t.exception(open(me.team, { name: 'First' }), /setup failed/)
  t.is(closed, 1)
  const [{ id }] = (await get(me.team)).data
  const rooms = await Promise.all([open(me.team, { id }), open(me.team, { id })])
  t.is(count, 2)
  await Promise.all(rooms.map((room) => close(room)))
  t.is(closed, 2)
})

test('the extensions entry exports the types used by a typed hook', (t) => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const types = fs.readFileSync(path.join(here, '../../types/extensions/index.d.ts'), 'utf8')
  for (const name of [
    'Ref',
    'Context',
    'Row',
    'SingleResult',
    'ListResult',
    'HookContext',
    'Line'
  ]) {
    t.ok(types.includes(`export type ${name} =`), name)
  }
})
