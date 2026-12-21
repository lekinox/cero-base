import b4a from 'b4a'
import { cero } from '../../src/index.js'
import {
  put,
  get,
  set,
  del,
  open,
  close,
  invite,
  watch,
  rotate,
  download
} from '../../src/operators/index.js'
import { decodeId } from '@cero-base/core/blobs/codec'
import { test, makeTestnet, spec, waitFor, joined } from '../utils.js'
import { Files } from '../../src/lib/files.js'
import { WAITS } from '../../src/lib/constants.js'
import { fetch } from '../../../core/test/helpers/index.js'

// what its url on this device gives
async function bytes(url) {
  const res = await fetch(url)
  return res.status === 200 ? b4a.from(await res.arrayBuffer()) : null
}

test('files: a hook on a room type can refuse writes and use other rows in the same transaction', async (t) => {
  const { bootstrap } = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap })
  t.teardown(() => close(me), { order: 5 })
  const off = cero.hook(me.team.files, {
    before: ({ op, row }) => op !== 'put' || row.name !== 'blocked',
    after: ({ op, row }, ctx) => op === 'put' && put(ctx.notes, { id: row.id, text: row.name })
  })
  const team = await open(me.team, { name: null })
  const file = { data: b4a.from('content'), type: 'text/plain', name: 'blocked' }
  await t.exception(put(team.files, file), /REFUSED/)
  t.alike((await get(team.files)).data, [])
  t.alike((await get(team.notes)).data, [])
  const { data } = await put(team.files, { ...file, name: 'allowed' })
  t.is((await get(team.notes, data.id)).data.text, 'allowed')
  t.is(data.memberId, me.id)
  off()
  const saved = await put(team.files, file)
  t.is((await get(team.notes, saved.data.id)).data, null)
})

test('files: put keeps the bytes and gives back the file, with a url served on this device; get and watch read it', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const seen = []
  const stream = watch(me.files)
  stream.on('data', ({ data }) => seen.push(data))

  const data = b4a.from('a tiny png')
  const { data: file } = await put(me.files, { data, type: 'image/png', name: 'pic.png' })
  t.alike([file.name, file.type, file.size], ['pic.png', 'image/png', data.byteLength])
  t.alike(await bytes(file.url), data, 'its url gives the bytes')

  const { data: row } = await get(me.files, file.id)
  t.alike([row.id, row.name, row.url], [file.id, 'pic.png', file.url], 'its row is the file')
  t.is((await get(me.files)).data[0].url, file.url, 'and a list reads each with its url')
  await waitFor(() => seen.at(-1)?.[0]?.url === file.url)
  t.pass('a watch too')

  await del(me.files, file.id)
  t.is((await get(me.files, file.id)).data, null, 'taken out, it is listed no more')
  stream.destroy()
  t.ok(me.device.served.size, 'this device serves what it holds the key of')
  await close(me)
  t.is(me.device.served.size, 0, 'and nothing once its context closed')
})

test('files: someone else in a shared context reads a file put there, by its url on their own device', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)
  const data = b4a.from('shared bytes')
  const { data: file } = await put(room.files, { data, type: 'text/plain' })

  const his = await waitFor(async () => (await get(theirs.files, file.id)).data)
  t.not(his.url, file.url, 'his own device serves it')
  await waitFor(async () => b4a.equals((await bytes(his.url)) ?? b4a.alloc(0), data))
  t.pass('and gives him the bytes')
  await close(bob)
  await close(alice)
})

test('files: a download brings every part of a file to this device, then gives the file; with nobody to give a part, TIMEOUT', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)
  const data = b4a.alloc(300 * 1024, 'x')
  const { data: file } = await put(room.files, { data, type: 'video/mp4' })
  const his = await waitFor(async () => (await get(theirs.files, file.id)).data)
  t.is((await download(theirs.files, his)).data.url, his.url, 'the file, once all of it is here')
  await t.exception(download(theirs.messages, his), /INVALID/, 'only from files')
  const { data: mine } = await put(alice.files, { data, type: 'video/mp4' })
  await t.exception(download(room.files, mine), /UNKNOWN/, 'and only a file in those files')

  await close(alice)
  const limit = WAITS.file
  WAITS.file = 50
  t.teardown(() => (WAITS.file = limit))
  t.alike(await theirs.files.store.bytes(file.id), data, 'kept here, its uploader gone')
  t.is((await download(theirs.files, file.id)).data.id, file.id, 'already here, at once')

  const { coreKey, blobId } = decodeId(file.id)
  const core = bob.device.storage.store.get({ key: coreKey })
  await core.ready()
  await core.clear(blobId.blockOffset + 1, blobId.blockOffset + 2)
  await core.close()
  await t.exception(download(theirs.files, file), /TIMEOUT/, 'one part gone, nobody to give it')

  WAITS.file = limit
  const owned = theirs._owned.size
  const waiting = download(theirs.files, file)
  await waitFor(() => theirs._owned.size > owned)
  const ended = t.exception(waiting, /CLOSED/, 'and closing the room ends a download that waits')
  await close(theirs)
  await ended
  await close(bob)
})

test('files: closing the device ends a download that waits, as CLOSED', async (t) => {
  const { bootstrap } = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap })
  const { data: file } = await put(me.files, { data: b4a.from('gone'), type: 'text/plain' })
  const { blobId } = decodeId(file.id)
  const blobs = await me.files.store._writing()
  await blobs.core.clear(blobId.blockOffset, blobId.blockOffset + blobId.blockLength)
  const owned = me._owned.size
  const waiting = download(me.files, file)
  await waitFor(() => me._owned.size > owned)
  const ended = t.exception(waiting, /CLOSED/)
  await close(me)
  await ended
})

test('files: a type that is no printable text is INVALID, and a reader adds none', async (t) => {
  const testnet = await makeTestnet(t)
  const opts = { bootstrap: testnet.bootstrap }
  const alice = await cero(await t.tmp(), spec, opts)
  const bob = await cero(await t.tmp(), spec, opts)
  const room = await open(alice.team, { name: 'Builders' })
  const theirs = await open(bob.team, { invite: await invite(room, { role: 'reader' }) })
  const data = b4a.from('x')

  await t.exception(put(room.files, { data, type: 'text/é' }), /INVALID/)
  t.is((await get(room.files)).data.length, 0, 'nothing was listed')
  await t.exception(put(theirs.files, { data, type: 'text/plain' }))
  await close(bob)
  await close(alice)
})

test('files: a field that is a file reads as the file, from get and from watch', async (t) => {
  const testnet = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap: testnet.bootstrap })
  const data = b4a.from('me.png')
  const { data: file } = await put(me.files, { data, type: 'image/png' })

  await set(me.settings, { theme: 'dark', picture: file.id })
  const { picture } = (await get(me.settings)).data
  t.alike(
    [picture.id, picture.type, picture.size, picture.url],
    [file.id, 'image/png', 6, file.url]
  )
  await waitFor(async () => b4a.equals((await bytes(picture.url)) ?? b4a.alloc(0), data))
  t.pass('and its url gives the bytes')

  const stream = watch(me.settings)
  const first = await new Promise((resolve) => stream.once('data', resolve))
  t.is(first.data.picture.url, file.url, 'a watch reads it so too')
  stream.destroy()
  await set(me.settings, { picture: null })
  t.is((await get(me.settings)).data.picture, null, 'a field with no file reads as none')
  await close(me)
})

test('files: a file someone named in a row is served to the others who read that row', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)
  const data = b4a.from('cover.png')
  const { data: file } = await put(room.files, { data, type: 'image/png' })
  const { data: note } = await put(room.notes, { text: 'look', cover: file.id })

  const his = await waitFor(async () => (await get(theirs.notes, note.id)).data)
  t.is(his.cover.id, file.id, 'he reads the field as the file')
  await waitFor(async () => b4a.equals((await bytes(his.cover.url)) ?? b4a.alloc(0), data))
  t.pass('and his device serves it, though he never read the list of files')
  const changed = await set(theirs.notes, Object.freeze({ ...his, text: 'edited' }))
  t.is(changed.data.createdBy, alice.id)
  t.is(changed.data.updatedBy, bob.id)
  t.is(changed.data.cover.id, file.id)
  t.is((await theirs.database.get('notes', his.id)).data.cover, file.id)
  t.is((await get(theirs.files)).size, 1)
  await set(theirs.notes, { id: his.id, cover: null })
  t.is((await get(theirs.notes, his.id)).data.cover, null)
  t.is(his.cover.id, file.id)
  await close(bob)
  await close(alice)
})

test('files: after a rotation a new file is kept under the new key, and the others read it and the ones from before', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)
  const read = async (id) => {
    const { data: row } = await get(theirs.files, id)
    return row ? bytes(row.url) : null
  }
  const arrived = (id, data) =>
    waitFor(async () => b4a.equals((await read(id)) ?? b4a.alloc(0), data))
  const [before, after] = [b4a.from('before the rotation'), b4a.from('after it')]

  const { data: old } = await put(room.files, { data: before, type: 'text/plain' })
  await arrived(old.id, before)
  await rotate(room)
  await waitFor(() => theirs.database.keyring.seq === 1)
  const { data: fresh } = await put(room.files, { data: after, type: 'text/plain' })
  t.ok(
    (await get(room.files, fresh.id)).data.stamp,
    'a file after the rotation names the key it is kept under'
  )

  await arrived(fresh.id, after)
  t.pass('someone else reads the new one')
  const base = theirs.database.encryptionKey
  const keys = [...bob.device.served.values()]
  t.ok(
    keys.some((key) => !b4a.equals(key, base)),
    'under a key of its own, not the one from before'
  )
  await arrived(old.id, before)
  t.pass('and still the one from before')
  await close(bob)
  await close(alice)
})

test('files: a watch that starts over after a prune forgets the rows it still waited to serve', (t) => {
  const device = { pruned: 0, served: new Set() }
  const files = new Files({ entry: { me: { device } }, database: { key: b4a.alloc(32) } })
  const looked = []
  files._resolve = (row, unserved) => {
    looked.push(row)
    unserved?.add(row)
    return row
  }
  const read = files.resolving({ store: files })
  read({ data: [{ id: 'gone' }] })
  device.pruned++
  read({ data: [] })
  looked.length = 0
  read({ data: [] })
  t.alike(looked, [], 'one no longer there is looked at no more')
})

test('files: a read looks a file row up only until its file is served; a table with no file field is handed on', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)
  const { data: file } = await put(room.files, { data: b4a.from('cover.png'), type: 'image/png' })
  const { data: note } = await put(room.notes, { text: 'look', cover: file.id })
  const his = await waitFor(async () => (await get(theirs.notes, note.id)).data)
  await waitFor(async () => (await bytes(his.cover.url)) !== null)

  const { database } = theirs
  const read = database.get
  const names = []
  database.get = (name, query) => {
    names.push(name)
    return read.call(database, name, query)
  }
  await get(theirs.notes, note.id)
  await get(theirs.notes)
  database.get = read
  t.ok(names.includes('notes'), 'the rows were read')
  t.absent(names.includes('files'), 'and no file row, its file served already')

  const item = { data: [{ id: 'm', text: 'hi' }] }
  const { store } = theirs.files
  t.is(
    store.fill(theirs.messages, item),
    item,
    'a get of a table with no file field copies nothing'
  )
  t.is(store.resolving(theirs.messages)(item), item, 'nor does a watch of it')
  await close(bob)
  await close(alice)
})

test('file edits keep the upload, author and earlier snapshots across peers', async (t) => {
  const { alice, bob, room, theirs } = await joined(t)
  t.teardown(() => Promise.all([close(bob), close(alice)]))
  const data = b4a.from('original')
  const type = 'text/plain'
  await t.exception(put(room.files, { data, type, typo: true }), /INVALID/)
  t.is(room.files.store._stores.size, 0, 'invalid fields never start an upload')
  const metadata = Object.freeze({ alt: 'before', size: 7 })
  const { data: first } = await put(room.files, Object.freeze({ data, type, metadata }))
  const { id, stamp, memberId, createdAt } = first
  t.is(memberId, alice.id)
  t.alike(first, (await get(room.files, id)).data)
  const seen = []
  const stream = watch(theirs.files, id)
  stream.on('data', ({ data }) => seen.push(data))
  await waitFor(() => seen.at(-1)?.metadata?.alt === 'before')
  const input = Object.freeze({
    ...first,
    metadata: { alt: 'after' },
    stamp: 123,
    memberId: bob.id
  })
  const { data: next } = await set(room.files, input)
  t.alike([next.id, next.stamp, next.memberId, next.createdAt], [id, stamp, memberId, createdAt])
  t.alike(next.metadata, { alt: 'after' })
  t.alike(first.metadata, metadata)
  await waitFor(() => seen.at(-1)?.metadata?.alt === 'after')
  t.alike(await bytes(seen.at(-1).url), data)
  t.alike(seen.find(Boolean).metadata, metadata)
  stream.destroy()
  t.alike((await set(room.files, { id, name: 'renamed' })).data.metadata, next.metadata)
  await t.exception(set(room.files, { id, data }), /INVALID/)
  await t.exception(set(room.files, { metadata }), /REQUIRED/)
  t.absent((await set(room.files, { id, metadata: null })).data.metadata)
  await del(room.files, id)
  t.alike(await set(room.files, { id, metadata }), { data: null })
  t.is((await get(room.files)).size, 0)
})
