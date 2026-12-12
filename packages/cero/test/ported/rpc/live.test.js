import test from 'brittle'
import b4a from 'b4a'
import c from 'compact-encoding'
import { Duplex } from 'streamx'

import { encodeId } from '@cero-base/core/blobs/codec'

import { put, set, get, del, open, watch, close } from '../../../src/index.js'
import { serve } from '../../../src/rpc/server.js'
import { connect } from '../../../src/rpc/client.js'
import { CLIENT } from '../../../src/lib/constants.js'
import { changedPart } from '../../../src/lib/changes.js'
import { spec } from '../fixtures/spec/index.js'
import { makeTestnet, waitUntil } from '../helpers/index.js'

test.configure({ timeout: 45000 })

function pair() {
  let a = null
  let b = null
  a = new Duplex({
    write(data, cb) {
      b.push(data)
      cb(null)
    }
  })
  b = new Duplex({
    write(data, cb) {
      a.push(data)
      cb(null)
    }
  })
  return [a, b]
}

async function openPair(t) {
  const testnet = await makeTestnet(t)
  const [serverStream, clientStream] = pair()
  const server = await serve(serverStream, spec, {
    storage: await t.tmp(),
    bootstrap: testnet.bootstrap
  })
  const client = await connect(clientStream, spec)
  t.teardown(
    async () => {
      await close(client).catch(() => {})
      await server.close().catch(() => {})
    },
    { order: 5 }
  )
  return { me: server.me, server, client }
}

// what each frame of a watched list carried: where it starts, how many rows it drops, how many it brings
function frames(client) {
  const seen = { open: false, list: [] }
  // the frames as the wire brings them: the client has no read of its own to wrap
  const { rpc } = client[CLIENT]
  const watching = rpc.watch.bind(rpc)
  rpc.watch = (asked) => {
    const wire = watching(asked)
    wire.on('data', ({ data, start, drop }) => {
      const rows = c.decode(c.any, data).data
      if (Array.isArray(rows) && seen.open) seen.list.push([start, drop, rows.length])
    })
    return wire
  }
  return seen
}

test('rpc: a watched list reads in the window as get() does after every write', async (t) => {
  const { me, client } = await openPair(t)
  const watched = [
    ['messages', undefined],
    ['messages', { reverse: true }],
    ['messages', { search: 'a' }],
    ['messages', { search: 'a', limit: 2 }],
    ['messages', { limit: 3, reverse: true }],
    ['files', undefined]
  ]
  const latest = watched.map(() => null)
  for (const [i, [name, query]] of watched.entries()) {
    const stream = watch(client[name], query)
    t.teardown(() => stream.destroy())
    stream.on('data', (snap) => (latest[i] = snap))
  }
  const agree = async () => {
    for (const [i, [name, query]] of watched.entries()) {
      const want = JSON.stringify(await get(client[name], query))
      const same = () => JSON.stringify(latest[i]) === want
      if (await waitUntil(same, 3000).catch(() => false)) continue
      t.fail(`${name} ${JSON.stringify(query)} reads other than get()`)
      return false
    }
    return true
  }

  let seed = 7
  const pick = (list) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return list[(seed >>> 16) % list.length]
  }
  const texts = ['ab', 'ba', 'a', 'b', 'cab', 'x']
  const some = async (name) => pick((await get(client[name])).data)
  for (let round = 0; round < 60; round++) {
    const text = pick(texts)
    const act = pick(['new', 'new', 'set', 'del', 'many', 'file', 'file', 'unfile'])
    const row = await some('messages')
    if (act === 'new') await put(client.messages, { text, attachment: b4a.from([round]) })
    if (act === 'set' && row) await set(client.messages, { id: row.id, text })
    if (act === 'del' && row) await del(client.messages, row.id)
    if (act === 'many') {
      await me.database.tx(async (tx) => {
        await tx.put('messages', { text })
        await tx.put('messages', { text: text + 'a' })
        if (row) await tx.del('messages', row.id)
      })
    }
    if (act === 'file') {
      await put(client.files, { data: b4a.from(`${text} ${round}`), type: 'text/plain' })
    }
    const file = act === 'unfile' ? await some('files') : null
    if (file) await del(client.files, file.id)
    if (!(await agree())) return
  }
  t.ok((await get(client.messages)).data.length > 3, 'rows were written')
  t.ok((await get(client.files)).data.length > 1, 'and files')
})

test('rpc: a write to a watched list crosses as the rows that changed, and no others', async (t) => {
  const { client } = await openPair(t)
  const rows = []
  for (let i = 0; i < 6; i++) rows.push((await put(client.messages, { text: `m${i}` })).data)
  for (let i = 0; i < 3; i++) {
    await put(client.files, { data: b4a.from(`f${i}`), type: 'text/plain' })
  }

  const seen = frames(client)
  let messages = null
  let files = null
  const streams = [watch(client.messages), watch(client.files)]
  for (const stream of streams) t.teardown(() => stream.destroy())
  streams[0].on('data', ({ data }) => (messages = data))
  streams[1].on('data', ({ data }) => (files = data))
  await waitUntil(() => messages?.length === 6 && files?.length === 3)
  const kept = messages[1]
  seen.open = true

  await put(client.messages, { text: 'm6' })
  await waitUntil(() => messages.length === 7)
  await set(client.messages, { id: rows[2].id, text: 'm2 again' })
  await waitUntil(() => messages[2].text === 'm2 again')
  await del(client.messages, rows[4].id)
  await waitUntil(() => messages.length === 6)
  await put(client.files, { data: b4a.from('f3'), type: 'text/plain' })
  await waitUntil(() => files.length === 4)

  t.alike(seen.list, [
    [6, 0, 1],
    [2, 1, 1],
    [4, 1, 0],
    [3, 0, 1]
  ])
  t.is(messages[1], kept, 'a row that did not change is the same object for the app')
})

test('rpc: the part of a list that changed lies between what both lists start and end with', (t) => {
  const [a, b, c, d, e] = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }))
  const part = (held, rows) => {
    const { start, drop, rows: fresh } = changedPart(held, rows)
    return [start, drop, fresh]
  }
  t.alike(part([], [a, b]), [0, 0, [a, b]], 'a first list is all new')
  t.alike(part([a, b], [a, b, c]), [2, 0, [c]], 'a row at the end')
  t.alike(part([b, c], [a, b, c]), [0, 0, [a]], 'a row at the start')
  t.alike(part([a, b, c], [a, c]), [1, 1, []], 'a row gone from the middle')
  t.alike(part([a, b, c], [a, d, c]), [1, 1, [d]], 'a row written over')
  t.alike(
    part([a, b, c, d], [a, e, d]),
    [1, 2, [e]],
    'two rows gone and one new between the same ends'
  )
  t.alike(part([a, b], [a, b]), [2, 0, []], 'the same list changes nothing')
  t.alike(part([a, b], []), [0, 2, []], 'an emptied list')
  t.alike(part([a, b], [c, d]), [0, 2, [c, d]], 'a list with nothing kept is sent whole')
})

const text = (name) => ({ data: b4a.from(name), type: 'text/plain', name })

// the snapshots of a watched ref, newest last
function snapshots(t, ref) {
  const seen = []
  const stream = watch(ref)
  t.teardown(() => stream.destroy())
  stream.on('data', ({ data }) => seen.push(data))
  return seen
}

test('rpc: each snapshot of a watched list is a list of its own, the app may sort it', async (t) => {
  const { client } = await openPair(t)
  for (const name of ['a', 'b', 'c']) await put(client.messages, { text: name })
  const seen = snapshots(t, client.messages)
  await waitUntil(() => seen.length === 1)
  seen[0].reverse()

  await put(client.messages, { text: 'd' })
  await waitUntil(() => seen.at(-1).length === 4)
  t.alike(
    seen.at(-1).map((row) => row.text),
    ['a', 'b', 'c', 'd']
  )
})

for (const side of ['worker', 'window']) {
  test(`live list: a watched list of files keeps in the ${side} the files that did not change`, async (t) => {
    const { me, client } = await openPair(t)
    const root = side === 'worker' ? me : client
    for (const name of ['a', 'b', 'c']) await put(root.files, text(name))
    const seen = snapshots(t, root.files)
    await waitUntil(() => seen.length === 1)
    const first = seen[0].slice()
    seen[0].reverse()

    await put(root.files, text('d'))
    await waitUntil(() => seen.at(-1).length === 4)
    t.ok(
      first.every((file) => seen.at(-1).includes(file)),
      'the three files are the rows read before'
    )
    t.alike(
      seen.at(-1).map((file) => file.id),
      (await get(root.files)).data.map((file) => file.id),
      'in order, whatever the app did to the list it was handed'
    )
    t.ok(
      seen.at(-1).every((file) => file.url && file.size === 1),
      'and every file is resolved'
    )
  })
}

test('live list: a file no key serves yet is tried again at the next snapshot, and every file once a closing handle took keys', async (t) => {
  const { me } = await openPair(t)
  const far = encodeId(
    b4a.alloc(32, 7),
    { blockOffset: 0, blockLength: 1, byteOffset: 0, byteLength: 3 },
    'text/plain'
  )
  // its own file first, so the key of its own files is held already
  await put(me.files, text('own'))
  await me.database.call('add-file', { id: far, name: 'far', stamp: 0, from: null })
  const had = new Set(me.device.served.keys())
  // served by file here, not by core: a put adds an entry too, so the far file's core is the one looked for
  const served = () =>
    [...me.device.served.keys()].find(
      (key) => !had.has(key) && key.startsWith(b4a.toHex(b4a.alloc(32, 7)))
    )

  // the epoch its key comes from has not reached this device
  me.files.store._key = () => null
  const seen = snapshots(t, me.files)
  await waitUntil(() => seen.length === 1)
  t.absent(served(), 'no key yet')

  delete me.files.store._key
  await put(me.files, text('a'))
  await waitUntil(() => seen.at(-1).length === 3)
  const entry = served()
  t.ok(entry, 'tried again once a snapshot followed')

  const team = await open(me.team, { name: 'team' })
  await team.database.call('add-file', { id: far, name: 'far', stamp: 0, from: null })
  await get(team.files)
  // closed for good, as a handle pushed out past maxIdleOpen is
  await team.close({ all: true })
  t.absent(me.device.served.has(entry), 'the team took the key as it closed')

  await put(me.files, text('b'))
  await waitUntil(() => seen.at(-1).length >= 4)
  t.ok(me.device.served.has(entry), 'served again once a snapshot followed')
  t.alike(
    seen
      .at(-1)
      .map((file) => file.name)
      .sort(),
    ['a', 'b', 'far', 'own'],
    'and the list holds each file once'
  )
})

test('live list: after a context closes, a write to a watched list of files crosses as the row it added', async (t) => {
  const { me, client } = await openPair(t)
  for (const name of ['a', 'b', 'c']) await put(client.files, text(name))
  const seen = frames(client)
  let files = null
  const stream = watch(client.files)
  t.teardown(() => stream.destroy())
  stream.on('data', ({ data }) => (files = data))
  await waitUntil(() => files?.length === 3)
  const kept = files[0]
  seen.open = true
  const pruned = me.device.pruned
  const team = await open(me.team, { name: 'team' })
  await team.close({ all: true })
  t.ok(me.device.pruned > pruned, 'a context closed')
  await put(client.files, text('d'))
  await waitUntil(() => files.length === 4)
  t.alike(seen.list, [[3, 0, 1]], 'the new file alone crossed')
  t.is(files[0], kept, 'a file that did not change is the same object for the app')
})
