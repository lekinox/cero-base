import test from 'brittle'
import b4a from 'b4a'
import AbortController from 'bare-abort-controller'
import { pair } from '../../../core/test/helpers/index.js'
import * as sdk from '../../src/index.js'
import * as ui from '../../src/rpc/client.js'
import { CLIENT } from '../../src/lib/constants.js'
import { serve } from '../../src/rpc/server.js'
import { makeTestnet, spec, waitFor } from '../utils.js'

const { cero } = sdk

test('the public verbs are the same on both sides except for local operations', (t) => {
  const common = [
    ...['get', 'set', 'put', 'del', 'watch', 'call', 'supports'],
    ...['open', 'close', 'invite', 'accept', 'decline', 'revoke', 'cancel', 'leave', 'rotate'],
    ...['reveal', 'switch', 'erase', 'activate', 'discover', 'suspend', 'resume', 'send']
  ]
  const calls = ['decline', 'dial', 'end', 'leave', 'mute', 'share']
  const local = ['tx', 'hook', 'derive', 'receive']
  t.is(sdk.tx, cero.tx)
  t.absent(ui.tx)
  for (const [api, names] of [
    [sdk, [...common, ...local]],
    [ui, common]
  ]) {
    t.alike(
      Object.keys(api.cero).sort(),
      [...names, 'calls', 't', 'STATUS', 'LOGS', 'SETUP', 'peek'].sort()
    )
    t.alike(Object.keys(api.cero.calls).sort(), calls)
    for (const name of names) t.is(api.cero[name], cero[name], name)
    for (const name of ['STATUS', 'LOGS', 'SETUP']) {
      t.is(api.cero[name], api[name])
      t.is(api[name], cero[name])
      t.ok(Object.isFrozen(api[name]))
    }
    t.is(api.cero.peek, api.peek)
    t.absent(api.connect)
    t.absent(api.schema)
  }
})

test('tx combines partial edits while reads see committed data', async (t) => {
  const { bootstrap } = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap })
  t.teardown(() => cero.close(me))
  const id = 'task'
  await cero.put(me.tasks, { id, text: 'first', status: 0 })
  await t.exception(cero.tx(me), /INVALID/)
  await t.exception(cero.tx(me, { length: 1 }), /INVALID/)

  const before = await sdk.tx(me, async (batch) => {
    await cero.set(batch.tasks, { id, text: 'edited' })
    await cero.set(batch.tasks, { id, status: 1 })
    await cero.set(batch.tasks, { id, status: 2 })
    return (await cero.get(batch.tasks, id)).data
  })
  t.alike([before.text, before.status], ['first', 0])
  const { data } = await cero.get(me.tasks, id)
  t.alike([data.text, data.status], ['edited', 2])
})

async function worker(t, opts, storage) {
  const [ipc, client] = pair()
  const server = await serve(ipc, spec, { ...opts, storage })
  t.teardown(() => server.close(), { order: 1 })
  return { server, client }
}

async function session(t) {
  const { bootstrap } = await makeTestnet(t)
  const { client, server } = await worker(t, { bootstrap }, await t.tmp())
  const page = await ui.cero(client, spec)
  t.teardown(() => cero.close(page))
  return { server, page }
}

async function snapshot(ref, query) {
  for await (const page of cero.watch(ref, query)) return page
}

test('launching with different credentials cannot replace an existing store', async (t) => {
  const { bootstrap } = await makeTestnet(t)
  const opts = { bootstrap }
  const storage = await t.tmp()
  const phone = await cero(await t.tmp(), spec, opts)
  t.teardown(() => cero.close(phone))
  const original = await cero(storage, spec, opts)
  await cero.set(original.messages, { id: 'saved', text: 'keep me' })
  await cero.close(original)

  const phrase = await cero.reveal(phone)
  const invite = await cero.invite(phone)
  await t.exception(cero(storage, spec, { ...opts, phrase }), /INVALID/)
  await t.exception(cero(storage, spec, { ...opts, invite }), /INVALID/)
  const { client, server } = await worker(t, opts, storage)
  await t.exception(ui.cero(client, spec, { phrase }), /INVALID/)
  await t.exception(ui.cero(client, spec, { invite }), /INVALID/)
  const me = await ui.cero(client, spec)
  t.is(me.id, original.id)
  await ui.cero.close(me)
  await server.close()
  const again = await cero(storage, spec, opts)
  t.teardown(() => cero.close(again))
  t.is(again.id, original.id)
  t.is((await cero.get(again.messages, 'saved')).data.text, 'keep me')
})

test('room selectors, identity changes and cancellation behave the same across IPC', async (t) => {
  const { server, page } = await session(t)
  for (const me of [server.me, page]) {
    for (const opts of [
      { id: '' },
      { invite: '  ' },
      undefined,
      { id: undefined },
      { id: undefined, name: 'typo' },
      { name: 'x', id: 'y' },
      'code',
      {}
    ]) {
      await t.exception(cero.open(me.team, opts), /INVALID/)
    }
    t.alike((await cero.get(me.team)).data, [])
    t.alike((await cero.get(me.handles)).data, [])
    await t.exception(cero.leave(me), /INVALID/)
    await t.exception(cero.erase({ ...me.device }), /INVALID/)
    await t.exception(cero.erase(me.device), /last device/)
    await t.exception(cero.switch(me, { invite: 'x', phrase: 'y' }), /INVALID/)
    const stop = new AbortController()
    const stream = cero.watch(me.messages, {}, { signal: stop.signal })
    await new Promise((resolve, reject) => stream.once('data', resolve).once('error', reject))
    stop.abort()
    await waitFor(() => stream.destroyed && server.streams.size === 0)
  }
})

test('a device held before a switch cannot erase the replacement over IPC', async (t) => {
  const { bootstrap } = await makeTestnet(t)
  const storage = await t.tmp()
  const phone = await cero(await t.tmp(), spec, { bootstrap })
  t.teardown(() => cero.close(phone))
  await cero.put(phone.messages, { id: 'kept', text: 'original' })
  const { client, server } = await worker(t, { bootstrap }, storage)
  const page = await ui.cero(client, spec)
  const old = page.device
  const phrase = await cero.reveal(phone)
  const linked = await ui.cero.switch(page, { phrase })
  await waitFor(async () => (await cero.get(phone.devices)).data.length === 2)
  await t.exception(ui.cero.erase(old), /INVALID/)
  const remote = (await ui.cero.get(linked.devices, phone.device.id)).data
  t.is(remote.id, phone.device.id)
  await t.exception(ui.cero.erase(remote), /INVALID/)
  await t.exception(ui.cero.leave(linked), /INVALID/)
  await t.exception(linked[CLIENT].verb(linked, 'erase', [null, false, old.id]), /wrong device/)
  const { error } = await linked[CLIENT].rpc.restore({ phrase, from: old.id })
  t.is(error.code, 'INVALID')
  t.ok(error.message.includes('wrong device'))
  t.is((await ui.cero.get(linked.messages, 'kept')).data.text, 'original')
  await ui.cero.erase(linked.device)
  await waitFor(async () => (await cero.get(phone.devices)).data.length === 1)
  t.absent(server.me)
  t.is(await cero.peek(storage, spec), null)
  t.is((await cero.get(phone.messages, 'kept')).data.text, 'original')
})

test('hook validates both rules before installing either and removes both together', async (t) => {
  const { bootstrap } = await makeTestnet(t)
  const me = await cero(await t.tmp(), spec, { bootstrap })
  t.teardown(() => cero.close(me))
  const before = ({ row }) => row.text !== 'blocked'
  t.exception(() => cero.hook(me.messages, {}), /INVALID/)
  t.exception(() => cero.hook(me.messages, { before, after: true }), /INVALID/)
  for (const ref of [
    me.local.tasks,
    me.logs,
    me.status,
    me.topics,
    me.nearby,
    me.team,
    me.team.status
  ]) {
    t.exception(() => cero.hook(ref, { before }), /INVALID/)
  }
  await cero.put(me.messages, { id: 'first', text: 'blocked' })
  const off = cero.hook(me.messages, {
    before,
    after: ({ row, set }) => set(me.settings, { theme: row.text })
  })
  await t.exception(cero.put(me.messages, { id: 'first', text: 'blocked' }), /REFUSED/)
  await cero.put(me.messages, { id: 'second', text: 'saved' })
  off()
  await cero.put(me.messages, { id: 'third', text: 'blocked' })
  t.is((await cero.get(me.settings)).data.theme, 'saved')
})

test('set and put preserve inputs and earlier snapshots across IPC and a restart', async (t) => {
  const { bootstrap } = await makeTestnet(t)
  const storage = await t.tmp()
  const { client, server } = await worker(t, { bootstrap }, storage)
  const page = await ui.cero(client, spec)
  const room = await ui.cero.open(page.team, { name: 'Notes' })
  const { data: file } = await ui.cero.put(room.files, {
    data: b4a.from('cover'),
    type: 'text/plain',
    metadata: { width: 240 }
  })
  t.alike(file.metadata, { width: 240 })
  const caption = { alt: 'blue' }
  const patch = Object.freeze({ ...file, metadata: Object.freeze(caption) })
  const changedFile = await ui.cero.set(room.files, patch)
  t.alike(changedFile.data, (await ui.cero.get(room.files, file.id)).data)
  t.alike(file.metadata, { width: 240 })
  const metadata = Object.freeze({ color: 'blue', crop: Object.freeze([4, 5]), pinned: false })
  const input = Object.freeze({ id: 'one', text: 'first', cover: file.id, metadata })
  await ui.cero.put(room.notes, input)
  const seen = []
  const stream = ui.cero.watch(room.notes, input.id)
  stream.on('data', ({ data }) => seen.push(data))
  await waitFor(() => seen.length)
  const previous = structuredClone(seen[0])
  const edit = Object.freeze({ ...previous, cover: Object.freeze(previous.cover), text: 'second' })
  const { data: saved } = await ui.cero.set(room.notes, edit)
  t.alike(saved, await ui.cero.get(room.notes, input.id).then(({ data }) => data))
  t.is(saved.cover.id, file.id)
  t.absent(saved.cover.metadata)
  t.alike(saved.metadata, metadata, 'the edited row retains nested app data')
  t.is((await ui.cero.get(room.files)).size, 1, 'the file is not uploaded twice')
  await t.exception(ui.cero.set(room.notes, { ...edit, cover: { url: file.url } }), /INVALID/)
  await waitFor(() => seen.at(-1)?.text === edit.text)
  t.is(seen.at(-1).cover.id, file.id, 'an edit keeps the file')
  const miss = await ui.cero.set(room.notes, { id: 'absent', text: 'no' }, { upsert: false })
  t.alike(miss, { data: null })
  const { data: changed } = await ui.cero.set(room.notes, {
    id: input.id,
    metadata: { ...saved.metadata, pinned: true }
  })
  t.alike(changed.metadata, { color: 'blue', crop: [4, 5], pinned: true })
  t.alike(saved.metadata, metadata, 'earlier snapshots keep their own values')
  const { data: replaced } = await ui.cero.set(room.notes, {
    id: input.id,
    metadata: { pinned: false }
  })
  t.alike(replaced.metadata, { pinned: false }, 'set replaces the supplied JSON field')
  await ui.cero.put(room.notes, { id: 'one', text: 'final', metadata })
  await waitFor(() => seen.at(-1)?.text === 'final')
  t.absent(seen.at(-1).cover, 'a replacement drops the omitted field')
  t.alike(seen[0], previous)
  t.alike(input, { id: 'one', text: 'first', cover: file.id, metadata })
  t.alike(edit, { ...previous, text: 'second' })
  stream.destroy()
  await ui.cero.close(page)
  await server.close()

  const me = await cero(storage, spec, { bootstrap })
  t.teardown(() => cero.close(me))
  const reopened = await cero.open(me.team, { id: room.id })
  t.alike((await cero.get(reopened.notes)).data, [seen.at(-1)])
  t.alike((await cero.get(reopened.notes, input.id)).data.metadata, metadata)
  t.alike((await cero.get(reopened.files, file.id)).data.metadata, caption)
})

test('one numeric status works on indexed handles and application rows, directly and over IPC', async (t) => {
  const { STATUS } = cero
  t.is(STATUS, ui.cero.STATUS)
  t.ok(Object.isFrozen(STATUS))
  t.is(new Set(Object.values(STATUS)).size, Object.keys(STATUS).length)
  t.is(STATUS.CONNECTING, 0)
  t.is(STATUS.CONNECTED, 1)
  const { server, page } = await session(t)
  const room = await cero.open(page.team, { name: 'test' })
  const input = Object.freeze({
    id: 'pending',
    key: b4a.alloc(32),
    type: 'team',
    status: STATUS.ASKING
  })
  const { data: pending } = await cero.set(page.handles, input)
  t.is(pending.status, STATUS.ASKING)
  t.absent('state' in pending)
  const query = Object.freeze({ status: STATUS.ASKING })
  const task = Object.freeze({ id: 'one', text: 'work', status: 0 })
  await cero.put(page.tasks, task)
  await cero.put(page.local.tasks, task)
  for (const me of [server.me, page]) {
    const {
      data: [current]
    } = await cero.get(me.team)
    t.is(current.id, room.id)
    t.is(current.status, STATUS.IN)
    for (const ref of [me.handles, me.team]) {
      const both = await cero.get(ref, { status: [STATUS.IN, STATUS.ASKING, STATUS.IN] })
      t.alike(both.data.map((item) => item.id).sort(), [current.id, pending.id].sort())
      t.is((await cero.get(ref, { status: [] })).size, 0)
      const result = await cero.get(ref, query)
      t.alike(result.data, [(await cero.get(ref, pending.id)).data])
      t.alike(await snapshot(ref, query), result)
    }
    for (const ref of [me.tasks, me.local.tasks]) {
      t.is((await cero.get(ref, { status: 0 })).data[0].text, 'work')
      t.is((await cero.get(ref, { status: 1 })).size, 0)
      t.is((await cero.get(ref, { status: [0, 1] })).size, 1)
    }
    await t.exception(cero.set(me.handles, { id: pending.id, status: STATUS.CONNECTED }), /INVALID/)
    t.is((await cero.get(me.handles, pending.id)).data.status, STATUS.ASKING)
  }
  const raw = (await server.me.database.get('handles', pending.id)).data
  t.is(raw.status, STATUS.ASKING, 'the index stores the public code')
  t.absent('state' in raw)
  await cero.set(page.handles, { id: pending.id, status: STATUS.DENIED })
  t.is((await cero.get(page.team, query)).size, 0)
  t.is(pending.status, STATUS.ASKING, 'the first snapshot is intact')
  t.is((await cero.get(page.team, pending.id)).data.status, STATUS.DENIED)
})

test('indexed handles preserve tie order for one status and insertion order across statuses', async (t) => {
  const { server, page } = await session(t)
  const { ASKING: status, CANCELLED, DENIED } = cero.STATUS
  const add = (id, status) =>
    cero.set(page.handles, { id, type: 'team', key: b4a.alloc(32), status })
  await add('first', CANCELLED)
  await add('z', status)
  await add('skip', DENIED)
  await add('a', status)
  await add('m', status)
  for (const me of [server.me, page]) {
    const ref = me.handles
    const expected = await cero.get(ref, { status, limit: 1 })
    t.is(expected.data[0].id, 'a', 'the status index breaks ties by id')
    t.is(expected.total, null)
    const query = Object.freeze({ status: Object.freeze([status]), limit: 1 })
    t.alike(await cero.get(ref, query), expected)
    t.alike(await snapshot(ref, query), expected)
    const next = { limit: 1, offset: 1, reverse: true, total: true }
    t.alike(
      await cero.get(ref, { status: [status, status], ...next }),
      await cero.get(ref, { status, ...next })
    )
    await t.exception(cero.get(ref, { status: [cero.STATUS.ANSWERED] }), /INVALID/)
    await t.exception(cero.get(ref, { status: [status, cero.STATUS.ANSWERED] }), /INVALID/)
    t.alike(await cero.get(ref, { status: undefined }), await cero.get(ref))
    const codes = Object.freeze([CANCELLED, status, CANCELLED])
    for (const handles of [me.handles, me.team]) {
      const all = await cero.get(handles, { status: codes })
      t.alike(
        all.data.map((row) => row.id),
        ['first', 'z', 'a', 'm']
      )
      const part = { status: codes, reverse: true, offset: 1, limit: 2 }
      const result = await cero.get(handles, part)
      t.alike(
        result.data.map((row) => row.id),
        ['a', 'z']
      )
      t.is(result.total, 4)
      t.alike(await snapshot(handles, part), result)
    }
  }
})

test('optional query fields and invalid queries behave alike in get and watch across IPC', async (t) => {
  const { server, page } = await session(t)
  await cero.put(page.tasks, { id: 'a', text: 'work', status: 0 })
  const query = Object.freeze({ status: 0, limit: undefined, text: undefined, fields: undefined })
  const expected = await cero.get(page.tasks, { status: 0 })
  for (const ref of [server.me.tasks, page.tasks]) {
    t.alike(await cero.get(ref, query), expected)
    t.alike(await snapshot(ref, query), expected)
    const invalid = [-1, 0.5, '0', null, [0, -1], [0, '4']].map((status) => ({ status }))
    for (const bad of [false, 0, [], ...invalid]) {
      await t.exception(cero.get(ref, bad), /INVALID/)
      await t.exception(snapshot(ref, bad), /INVALID/)
    }
  }
})

test('status filters compose with ranges, search and pagination in local and shared stores', async (t) => {
  const { server, page } = await session(t)
  for (const ref of [page.tasks, page.local.tasks]) {
    for (const [id, status, text] of [
      ['a', 0, 'yes'],
      ['b', 1, 'yes'],
      ['c', 4, 'no'],
      ['d', 0, 'yes']
    ]) {
      await cero.put(ref, { id, status, text })
    }
  }
  const status = Object.freeze([4, 0, 4])
  const cases = [
    [{ status: [] }, '', 0],
    [{ status: [0, 0] }, 'ad', 2],
    [{ status, limit: 0, total: true }, '', 3],
    [{ status, reverse: true, offset: 1, limit: 1 }, 'c', 3],
    [{ status, offset: 5, limit: 2 }, '', 3],
    [{ status, gt: 'a', lte: 'c' }, 'c', 1],
    [{ status, search: 'yes', fields: ['text'], reverse: true, limit: 1 }, 'd', 2],
    [{ status, id: 'b' }, '', 0],
    [{ status, id: 'd' }, 'd', 1]
  ]
  for (const ref of [server.me.tasks, server.me.local.tasks, page.tasks, page.local.tasks]) {
    for (const [query, ids, total] of cases) {
      const result = await cero.get(ref, Object.freeze(query))
      t.is(result.data.map((row) => row.id).join(''), ids)
      t.is(result.total, total)
      for await (const first of cero.watch(ref, query)) {
        t.alike(first, result)
        t.alike(await cero.get(ref, query), result, 'a live list preserves the same page')
        break
      }
    }
  }
})

test('a multi-status watch ignores other statuses and filters before paging', async (t) => {
  const { server, page } = await session(t)
  for (const [id, status] of [
    ['a', 4],
    ['b', 2],
    ['c', 0]
  ]) {
    await cero.put(page.tasks, { id, status })
  }
  const query = Object.freeze({ status: Object.freeze([4, 0, 4]), offset: 1, limit: 1 })
  const stream = cero.watch(page.tasks, query)
  const pages = []
  stream.on('data', (page) => pages.push(page))
  await waitFor(() => pages.length)
  t.is(pages[0].data[0].id, 'c')
  t.is(pages[0].total, 2)
  await cero.set(server.me.tasks, { id: 'b', status: 1 })
  await cero.set(server.me.tasks, { id: 'b', status: 4 })
  await waitFor(() => pages.at(-1)?.total === 3)
  t.is(pages.length, 2)
  t.is(pages[1].data[0].id, 'b')
  t.alike(pages[1], await cero.get(page.tasks, query))
  await cero.del(server.me.tasks, 'b')
  await waitFor(() => pages.at(-1).total === 2)
  t.alike(pages.at(-1), pages[0], 'deleting a match brings the next row back')
  t.is(pages[1].data[0].id, 'b', 'the previous snapshot is intact')
  stream.destroy()
})

test('collection metadata follows the original member and the last editor across replacements', async (t) => {
  const { bootstrap } = await makeTestnet(t)
  const host = await cero(await t.tmp(), spec, { bootstrap })
  const guest = await cero(await t.tmp(), spec, { bootstrap })
  t.teardown(() => Promise.all([host, guest].map((me) => cero.close(me))))
  const room = await cero.open(host.team, { name: 'Shared' })
  const other = await cero.open(guest.team, { invite: await cero.invite(room) })
  const fake = {
    createdBy: guest.id,
    updatedBy: guest.id,
    memberId: guest.id,
    index: 999,
    createdAt: 1,
    updatedAt: 2
  }
  const input = Object.freeze({ ...fake, id: 'a', text: 'one', status: 0 })
  const { data: first } = await cero.put(room.tasks, input)
  t.is(first.createdBy, host.id)
  t.is(first.updatedBy, host.id)
  t.absent('memberId' in first)
  t.ok(first.createdAt > 2 && first.updatedAt === first.createdAt && first.index !== 999)
  t.alike(first, (await cero.get(room.tasks, first.id)).data)
  await waitFor(async () => (await cero.get(other.tasks, first.id)).data)
  const before = structuredClone(first)
  const edit = Object.freeze({ ...first, text: 'two', createdBy: guest.id })
  const { data: second } = await cero.set(other.tasks, edit)
  const { data: last } = await cero.put(other.tasks, { ...fake, id: first.id, text: 'three' })
  for (const row of [second, last]) {
    t.is(row.createdAt, first.createdAt)
    t.is(row.index, first.index)
    t.is(row.createdBy, host.id)
    t.is(row.updatedBy, guest.id)
    t.ok(row.updatedAt >= first.updatedAt)
  }
  t.is(second.status, 0)
  t.absent(last.status, 'put clears only the omitted app field')
  await waitFor(async () => (await cero.get(room.tasks, first.id)).data?.text === 'three')
  const query = { createdBy: host.id, updatedBy: guest.id }
  t.alike((await cero.get(room.tasks, query)).data, [last])
  t.is((await cero.get(room.tasks, { updatedBy: host.id })).size, 0)
  const fields = Object.freeze(['updatedBy'])
  t.is((await cero.get(room.tasks, { search: guest.id, fields })).size, 1)
  t.alike(fields, ['updatedBy'])
  t.alike(first, before)
  t.is(input.index, 999)
  t.is(edit.updatedBy, host.id)
  await cero.del(other.tasks, first.id)
  const { data: fresh } = await cero.set(other.tasks, { id: first.id, text: 'new' })
  t.ok(fresh.index > first.index)
  t.is(fresh.createdBy, guest.id)
  t.is(fresh.updatedBy, guest.id)
})

test('a query means the same for a snapshot and a watch, locally, shared and over IPC', async (t) => {
  const { server, page } = await session(t)
  for (const ref of [page.tasks, page.local.tasks]) {
    for (const id of ['a', 'b', 'c', 'd']) {
      await cero.put(ref, { id, text: id, status: Number(id === 'b') })
    }
  }
  const query = Object.freeze({ status: 0, offset: 1, limit: 1, reverse: true, total: true })
  for (const me of [server.me, page]) {
    for (const ref of [me.tasks, me.local.tasks]) {
      const clipped = await cero.get(ref, { limit: 1 })
      t.is(clipped.total, null, 'a full page without a count has an unknown total')
      clipped.data[0].text = 'changed in the UI'
      const original = await cero.get(ref, clipped.data[0].id)
      t.is(original.data.text, original.data.id, 'editing a result leaves the stored row intact')
      const one = await cero.get(ref, 'c')
      const list = { data: [one.data], size: 1, limit: 1, offset: 1, total: 3 }
      t.alike(await cero.get(ref, query), list)
      t.alike(await snapshot(ref, query), list)
      t.alike(await cero.get(ref, 'absent'), { data: null })
      t.alike(await cero.set(ref, { id: 'none' }, { upsert: false }), { data: null })
      t.alike(await cero.get(ref, { ...query, offset: 3 }), {
        data: [],
        size: 0,
        limit: 1,
        offset: 3,
        total: 3
      })
      t.alike(await cero.get(ref, { limit: 0, total: true }), {
        data: [],
        size: 0,
        limit: 0,
        offset: 0,
        total: 4
      })
      t.alike(await cero.get(ref, { id: 'c' }), {
        data: [one.data],
        size: 1,
        limit: null,
        offset: 0,
        total: 1
      })
      await t.exception(cero.get(ref, { offset: -1 }), /INVALID/)
      await t.exception(cero.get(ref, { limit: 0.5 }), /INVALID/)
    }
    await t.exception(cero.get(me.messages, { status: 1 }), /INVALID/)
    await t.exception(cero.get(me.tasks, { statsu: 1 }), /INVALID/)
    await t.exception(cero.get(me.tasks, { status: ['0'] }), /INVALID/)
    const invalid = cero.watch(me.tasks, { statsu: 1 })
    await t.exception(invalid[Symbol.asyncIterator]().next(), /INVALID/)
    const { data: local } = await cero.get(me.local.tasks, 'c')
    t.absent('memberId' in local || 'createdBy' in local || 'updatedBy' in local)
  }
  const pages = []
  const stream = cero.watch(page.tasks, { ...query, changes: true })
  stream.on('data', (value) => pages.push(value))
  await waitFor(() => pages.length)
  const first = structuredClone(pages[0])
  await cero.set(server.me.tasks, { id: 'c', status: 1 })
  await waitFor(() => pages.at(-1)?.data[0]?.id === 'a')
  const { changes, reset, ...next } = pages.at(-1)
  t.alike(next, await cero.get(page.tasks, query))
  t.absent(reset)
  t.alike(
    changes.map(({ prev, next }) => [prev?.id, next?.id]),
    [
      [undefined, 'a'],
      ['c', undefined]
    ]
  )
  t.alike(pages[0], first, 'changes do not mutate earlier pages')
  stream.destroy()
})

test('opt-in logs contain only lifecycle events and safe error codes', async (t) => {
  const { bootstrap } = await makeTestnet(t)
  const storage = await t.tmp()
  const logs = []
  const errors = []
  const onlog = (entry) => {
    logs.push(entry)
    if (entry.level === 'error') return Promise.reject(new Error('logger offline'))
    throw new Error('logger offline')
  }
  const opts = { bootstrap, onlog, onerror: (err) => errors.push(err) }
  await t.exception(cero(storage, spec, { ...opts, phrase: 'secret phrase' }))
  const me = await cero(storage, spec, opts)
  const room = await cero.open(me.team, { name: 'secret name' })
  const error = Object.assign(new Error('secret message'), { code: 'SECRET' })
  room.onerror(error)
  t.is(errors[0], error)
  await t.exception(cero.put(room.notes, { secret: 'secret data' }), /INVALID/)
  await cero.put(room.notes, { text: 'secret content' })
  t.is((await cero.get(room.notes)).data[0].text, 'secret content')
  await cero.close(me)
  t.ok(logs.some((e) => e.event === 'startup' && e.level === 'warn'))
  t.ok(logs.some((e) => e.event === 'open' && e.level === 'info'))
  t.ok(logs.some((e) => e.event === 'close'))
  t.ok(logs.some((e) => e.event === 'write' && e.code === 'INVALID'))
  t.is(logs.filter((e) => e.event === 'background' && e.code === 'UNKNOWN').length, 1)
  t.ok(logs.every((e) => Number.isSafeInteger(e.createdAt)))
  t.ok(
    logs.every((e) =>
      Object.keys(e).every((k) => ['event', 'level', 'code', 'createdAt'].includes(k))
    )
  )
  for (const value of ['secret', me.id, room.id, storage]) {
    t.absent(JSON.stringify(logs).toLowerCase().includes(value.toLowerCase()))
  }
})

test('log history is opt-in, bounded, read-only, local to the active identity and ephemeral', async (t) => {
  const { bootstrap } = await makeTestnet(t)
  const storage = await t.tmp()
  const opts = { bootstrap, onerror() {} }
  for (const logs of [-1, 0.1, Infinity, '3']) {
    await t.exception(cero(storage, spec, { ...opts, logs }), /INVALID/)
  }
  const me = await cero(storage, spec, { ...opts, logs: 3 })
  const emit = (data) => me.onerror(Object.assign(new Error('do not persist'), data))
  emit({ code: 'TIMEOUT' })
  emit({ code: 'NETWORK_ERROR' })
  emit({ code: 'PRIVATE_KEY', fatal: true })
  const before = await cero.get(me.logs)
  t.alike(
    before.data.map((e) => e.level),
    ['warn', 'error', 'critical']
  )
  t.is(before.total, 3)
  t.is(before.data[2].code, 'UNKNOWN')
  t.absent(JSON.stringify(before).includes('PRIVATE_KEY'))
  const first = before.data[0]
  before.data.length = 0
  t.alike((await cero.get(me.logs, first.id)).data, first)
  emit({ code: 'DENIED' })
  t.is((await cero.get(me.logs, first.id)).data, null)
  const last = await cero.get(me.logs, { reverse: true, limit: 1, offset: 1 })
  t.alike([last.size, last.total, last.data[0].level], [1, 3, 'critical'])
  await t.exception(cero.del(me.logs, last.data[0].id), /INVALID/)
  await cero.close(me)
  const again = await cero(storage, spec, { ...opts, logs: 3 })
  t.is((await cero.get(again.logs, { event: 'background' })).size, 0)
  await cero.close(again)
  const plain = await cero(storage, spec, opts)
  plain.onerror(new Error('history disabled'))
  t.is((await cero.get(plain.logs)).size, 0)
  await cero.close(plain)
})

test('a member returned by id can be edited without storing its status or mutating the input', async (t) => {
  const { page } = await session(t)
  const room = await ui.cero.open(page.team, { name: 'Editors' })
  const { data } = await ui.cero.get(room.members, page.id)
  const patch = Object.freeze({ ...data, name: 'Alex' })
  const { data: saved } = await ui.cero.set(room.members, patch)
  t.is(saved.name, 'Alex')
  t.is(saved.status, cero.STATUS.IN)
  t.is(patch.status, cero.STATUS.IN)
  t.is(saved.createdAt, data.createdAt)
  t.alike(saved.key, data.key)
  await t.exception(
    ui.cero.set(room.members, { ...patch, name: 'Ignored', status: cero.STATUS.REMOVED }),
    /INVALID/
  )
  const { data: members } = await ui.cero.get(room.members)
  t.is(members[0].name, 'Alex')
  t.absent('status' in members[0])
})
