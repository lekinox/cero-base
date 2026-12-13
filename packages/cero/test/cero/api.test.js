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
    ...['open', 'close', 'invite', 'accept', 'deny', 'revoke', 'cancel', 'leave', 'rotate'],
    ...['reveal', 'switch', 'erase', 'activate', 'discover', 'suspend', 'resume', 'send']
  ]
  const calls = ['decline', 'dial', 'end', 'leave', 'mute', 'share']
  const local = ['peek', 'transact', 'hook', 'derive', 'receive']
  for (const [api, names] of [
    [sdk, [...common, ...local]],
    [ui, common]
  ]) {
    t.alike(Object.keys(api.cero).sort(), [...names, 'calls', 't'].sort())
    t.alike(Object.keys(api.cero.calls).sort(), calls)
    for (const name of names) t.is(api.cero[name], cero[name], name)
    t.absent(api.connect)
    t.absent(api.schema)
  }
})

async function worker(t, opts, storage) {
  const [ipc, client] = pair()
  const server = await serve(ipc, spec, { ...opts, storage })
  t.teardown(() => server.close(), { order: 1 })
  return { server, client }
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
  const { bootstrap } = await makeTestnet(t)
  const { client, server } = await worker(t, { bootstrap }, await t.tmp())
  const page = await ui.cero(client, spec)
  t.teardown(() => ui.cero.close(page))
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
  await t.exception(linked[CLIENT].rpc.restore({ phrase, from: old.id }), /wrong device/)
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
    type: 'text/plain'
  })
  const input = Object.freeze({ id: 'one', text: 'first', cover: file.id })
  await ui.cero.put(room.notes, input)
  const seen = []
  const stream = ui.cero.watch(room.notes, input.id)
  stream.on('data', ({ data }) => seen.push(data))
  await waitFor(() => seen.length)
  const previous = structuredClone(seen[0])
  const edit = Object.freeze({ id: 'one', text: 'second' })
  await ui.cero.set(room.notes, edit)
  await waitFor(() => seen.at(-1)?.text === edit.text)
  t.is(seen.at(-1).cover.id, file.id, 'an edit keeps the file')
  const miss = await ui.cero.set(room.notes, { id: 'absent', text: 'no' }, { upsert: false })
  t.is(miss, null)
  await ui.cero.put(room.notes, { id: 'one', text: 'final' })
  await waitFor(() => seen.at(-1)?.text === 'final')
  t.absent(seen.at(-1).cover, 'a replacement drops the omitted field')
  t.alike(seen[0], previous)
  t.alike(input, { id: 'one', text: 'first', cover: file.id })
  t.alike(edit, { id: 'one', text: 'second' })
  stream.destroy()
  await ui.cero.close(page)
  await server.close()

  const me = await cero(storage, spec, { bootstrap })
  t.teardown(() => cero.close(me))
  const reopened = await cero.open(me.team, { id: room.id })
  t.alike((await cero.get(reopened.notes)).data, [seen.at(-1)])
  t.is((await cero.get(reopened.files, file.id)).data.id, file.id, 'the file itself still exists')
})
