import test from 'brittle'
import process from 'process'
import { rmSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { Duplex } from 'streamx'
import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import { parse } from 'sdp-transform'

import { STATUS, cero, t } from '../../src/index.js'
import { build } from '../../src/build/index.js'
import { calls } from '../../src/extensions/index.js'
import { serve } from '../../src/rpc/server.js'
import * as ui from '../../src/rpc/client.js'
import { Media, DURATIONS } from '../../src/calls/media.js'
import { makeTestnet, waitFor } from '../utils.js'
import { webrtc } from '../fixtures/webrtc.js'

test.configure({ timeout: 90000 })

const waitUntil = (fn, timeout = 30000) => waitFor(fn, { timeout })

// the UI's client behind what it holds, to ask the worker what the verbs never would
const clientOf = (held) => held[Object.getOwnPropertySymbols(held)[0]]

const here = dirname(fileURLToPath(import.meta.url))
const buildRoot = join(here, '..', 'fixtures', '.build-media')
process.on('exit', () => rmSync(buildRoot, { recursive: true, force: true }))

const extensions = [calls()]
await build(
  buildRoot,
  { room: { messages: t.collection({ text: t.string }) } },
  {
    extensions
  }
)
const { spec } = await import(pathToFileURL(join(buildRoot, 'index.js')).href)

function pipe() {
  let a, b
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

// a device whose UI runs Cero itself, one whose UI reaches its worker over RPC, or a worker with no WebRTC
async function device(t, testnet, how) {
  const rtc = webrtc()
  const errors = []
  const onerror = (err) => errors.push(err)
  if (how !== 'rpc') {
    const me = await cero(await t.tmp(), spec, {
      bootstrap: testnet.bootstrap,
      extensions,
      webrtc: how === 'local' ? rtc : null,
      onerror
    })
    t.teardown(() => me.close().catch(() => {}), { order: 5 })
    return { how, me, rtc, errors }
  }
  const [a, b] = pipe()
  const server = await serve(a, spec, {
    storage: await t.tmp(),
    bootstrap: testnet.bootstrap,
    extensions,
    onerror
  })
  const me = await ui.cero(b, spec, { webrtc: rtc, onerror })
  t.teardown(
    async () => {
      await ui.close(me).catch(() => {})
      await server.close().catch(() => {})
    },
    { order: 5 }
  )
  return { how, me, rtc, errors, server }
}

// a room the first device made and the others joined, each able to write in it
async function ward(t, kinds, testnet = null) {
  testnet ??= await makeTestnet(t)
  const people = []
  for (const how of kinds) {
    const person = await device(t, testnet, how)
    person.room = people.length
      ? await cero.open(person.me.room, { invite: await cero.invite(people[0].room) })
      : await cero.open(person.me.room, { name: 'ward' })
    const store = worker(person, person.room).database
    await waitUntil(() => store.writable)
    await waitUntil(
      async () =>
        (await cero.get(people[0]?.room.members ?? person.room.members, person.me.id)).data
    )
    person.device = hid.encode(store.writerKey)
    people.push(person)
  }
  return { testnet, people }
}

// what the worker holds for a handle or a line the UI has
function worker(person, ctx) {
  return person.server ? person.server.contexts.get(ctx.id) : ctx
}

function quiet(t, people) {
  const messages = people.flatMap(({ errors }) => errors.map((err) => err.message))
  t.alike(messages, [], 'no device reported an error')
}

async function linked(line, n) {
  return waitUntil(async () => {
    const { data } = await cero.get(line.peers)
    return (
      data.length === n &&
      data.every((peer) => peer.status === STATUS.CONNECTED && peer.stream) &&
      data
    )
  })
}

// the local port the worker holds for the other device, as its call key names it
async function portOf(person, line, other) {
  const { data } = await cero.get(person.room.participants, other.device)
  return worker(person, line)._call.peers.get(hex(data.key))
}

function hex(key) {
  return b4a.toString(hid.decode(key), 'hex')
}

function open(rtc) {
  return rtc.pcs.filter((pc) => !pc.closed)
}

function routed(pc) {
  return parse(pc.remoteDescription.sdp).media.map((media) => ({
    port: media.port,
    ip: media.connection.ip,
    candidates: media.candidates.map(({ ip, port, type }) => ({ ip, port, type }))
  }))
}

function uncaught(t) {
  const seen = []
  const fn = (err) => seen.push(err)
  process.on('uncaughtException', fn)
  t.teardown(() => process.off('uncaughtException', fn))
  return seen
}

// short rounds and hold for the test, restored after it
function sampling(t, durations) {
  const was = { ...DURATIONS }
  Object.assign(DURATIONS, durations)
  t.teardown(() => Object.assign(DURATIONS, was))
}

// the media of device z alone, its microphone on, with a connection up to each of `ids`, which z
// offers; `said` holds each level it says with the readings taken by then
function up(rtc, ids = ['a']) {
  const said = []
  const errors = []
  const media = new Media(rtc, {
    send: () => {},
    onchange: () => {},
    onerror: (err) => errors.push(err),
    onlevel: (level) => said.push([level, rtc.read])
  })
  media.update({
    self: { id: 'z', audio: true, video: true, screen: false },
    peers: ids.map((id, i) => ({ id, port: i + 1 }))
  })
  media.share(rtc.camera())
  for (const pc of rtc.pcs) pc.state('connected')
  return { media, said, errors }
}

// the app dies with its line open: no leave reaches the log
async function crashed(me) {
  me.device.calls._hangup = async (id) => {
    await (await me.device.calls.lines.get(id))?._drop()
    return null
  }
  await me.close()
}

test('media: two devices dial, and the offer and answer pass through their workers', async (t) => {
  const { people } = await ward(t, ['local', 'rpc'])
  const [a, b] = people
  a.camera = a.rtc.camera()
  b.camera = b.rtc.camera()
  a.line = await cero.calls.dial(a.room, { stream: a.camera })
  b.line = await cero.calls.dial(b.room, { stream: b.camera })
  await linked(a.line, 1)
  await linked(b.line, 1)

  for (const [me, other] of [
    [a, b],
    [b, a]
  ]) {
    const side = `on the ${me.how} side`
    t.is(me.rtc.pcs.length, 1, `one connection ${side}`)
    const [pc] = me.rtc.pcs
    t.alike(
      pc.config,
      { iceServers: [], rtcpMuxPolicy: 'require', bundlePolicy: 'max-bundle' },
      `no ICE server, one port ${side}`
    )
    const offers = me.device > other.device
    t.is(pc.localDescription.type, offers ? 'offer' : 'answer', `the higher id offers ${side}`)
    t.is(pc.remotes.length, 1, `one remote description ${side}`)
    t.is(pc.remoteDescription.type, offers ? 'answer' : 'offer')
    const port = await portOf(me, me.line, other)
    const lane = { port, ip: '127.0.0.1', candidates: [{ ip: '127.0.0.1', port, type: 'host' }] }
    t.alike(routed(pc), [lane, lane, lane], `routed to the worker's port only ${side}`)
    t.alike(
      pc.transceivers.map(({ mid, sender }) => [mid, sender.track]),
      [
        ['0', me.camera.getAudioTracks()[0]],
        ['1', me.camera.getVideoTracks()[0]],
        ['2', null]
      ],
      `the microphone, the camera and no screen on their lanes ${side}`
    )
    t.ok(
      pc.transceivers.every(({ direction }) => direction === 'sendrecv'),
      `every lane sends and receives ${side}`
    )
    const [peer] = (await cero.get(me.line.peers)).data
    t.is(peer.id, other.device)
    t.alike(
      peer.stream.getTracks(),
      pc.transceivers.slice(0, 2).map(({ receiver }) => receiver.track),
      `their microphone and camera ${side}`
    )
    t.is(peer.screen, null, `no screen ${side}`)
  }
  quiet(t, people)
})

test('media: a mute takes the track off at once and shows on the other side, on the same connection', async (t) => {
  const { people } = await ward(t, ['rpc', 'local'])
  const [a, b] = people
  const camera = a.rtc.camera()
  const one = await cero.calls.dial(a.room, { stream: camera })
  const two = await cero.calls.dial(b.room, { stream: b.rtc.camera() })
  await linked(one, 1)
  await linked(two, 1)
  const [pc] = a.rtc.pcs
  const [mic] = camera.getAudioTracks()
  const [cam] = camera.getVideoTracks()
  const sender = (i) => pc.transceivers[i].sender.track

  const muting = cero.calls.mute(one.audio)
  t.is(mic.enabled, false, 'the microphone is off before the flag is written')
  t.is(sender(0), null, 'and its lane sends nothing')
  await muting
  const [seen] = await waitUntil(async () => {
    const { data } = await cero.get(two.peers)
    return data[0]?.audio === false && data
  })
  t.ok(
    seen.status === STATUS.CONNECTED && seen.stream,
    'a muted device is still connected, with its stream'
  )

  await cero.calls.mute(one.video)
  t.is(cam.enabled, false)
  t.is(sender(1), null)
  await cero.calls.mute(one.audio, false)
  t.is(mic.enabled, true)
  t.is(sender(0), mic, 'unmuted, the microphone is back on its lane')
  await waitUntil(async () => {
    const { data } = await cero.get(two.peers)
    return data[0]?.audio === true && data[0].video === false
  })
  t.is(a.rtc.pcs.length, 1, 'no new connection on either side')
  t.is(b.rtc.pcs.length, 1)

  // a link that drops shows no media until it is back, the device still on the call
  const [theirs] = b.rtc.pcs
  theirs.state('disconnected')
  const [down] = await waitUntil(async () => {
    const { data } = await cero.get(two.peers)
    return data[0]?.status === STATUS.RECONNECTING && data
  })
  t.is(down.stream, null, 'no media while disconnected')
  t.is(down.id, a.device, 'and still on the call')
  theirs.state('connected')
  const [back] = await linked(two, 1)
  t.is(back.stream, seen.stream, 'the same stream when it is back')
  quiet(t, people)
})

test('line: a lane reads as on or off, as this device row shows it, in the worker and in the UI', async (t) => {
  const { people } = await ward(t, ['local', 'rpc'])
  const [a, b] = people
  const one = await cero.calls.dial(a.room, { stream: a.rtc.camera() })
  const two = await cero.calls.dial(b.room, { stream: b.rtc.camera() })
  await linked(one, 1)
  await linked(two, 1)
  const read = async (line) => {
    const lanes = [line.audio, line.video, line.screen]
    return Promise.all(lanes.map(async (lane) => (await cero.get(lane)).data))
  }
  t.alike(await read(one), [true, true, false], 'microphone and camera on, no screen')
  t.alike(await read(two), [true, true, false], 'in the UI')

  const seen = { audio: [], screen: [] }
  for (const lane of ['audio', 'screen']) {
    cero.watch(two[lane]).on('data', ({ data }) => seen[lane].push(data))
  }
  await cero.calls.mute(two.audio)
  await cero.calls.share(two.screen, b.rtc.screen())
  await waitUntil(() => seen.audio.at(-1) === false && seen.screen.at(-1) === true)
  t.alike(seen, { audio: [true, false], screen: [false, true] }, 'a watch follows each')
  await cero.calls.mute(one.video)
  await waitUntil(async () => (await cero.get(one.video)).data === false)
  const changes = cero.watch(one.video, { changes: true })
  for await (const snap of changes) {
    t.alike([snap.data, snap.changes], [false, [{ prev: null, next: false }]], 'with changes')
    break
  }

  await cero.calls.leave(two)
  t.alike(await read(two), [null, null, null], 'nothing once its line closed')
  await cero.calls.leave(one)
  t.alike(await read(one), [null, null, null])
  quiet(t, people)
})

test('media: two devices on calls in two rooms at once hold a connection for each, and closing one leaves the other', async (t) => {
  const { people } = await ward(t, ['local', 'rpc'])
  const [a, b] = people
  a.lobby = await cero.open(a.me.room, { name: 'lobby' })
  b.lobby = await cero.open(b.me.room, { invite: await cero.invite(a.lobby) })
  await waitUntil(() => worker(b, b.lobby).database.writable)
  await waitUntil(async () => (await cero.get(a.lobby.members, b.me.id)).data)

  const lines = []
  for (const person of [a, b]) {
    for (const room of [person.room, person.lobby]) {
      lines.push(await cero.calls.dial(room, { stream: person.rtc.camera() }))
    }
  }
  const [one, lobby, two, theirs] = lines
  t.not(lobby, one, 'a line for each room')
  for (const line of lines) await linked(line, 1)
  t.is(open(a.rtc).length, 2, 'a connection for each call')
  t.is(open(b.rtc).length, 2, 'on the other device too')

  await cero.close(lobby)
  await waitUntil(async () => (await cero.get(theirs.peers)).data.length === 0)
  t.is(open(a.rtc).length, 1, 'the call left closes its connection')
  const [still] = await linked(one, 1)
  t.is(still.id, b.device, 'the other call goes on')
  await linked(two, 1)
  quiet(t, people)
})

test('media: a track the app turned off stays off through a dial and a share, and a muted lane stays muted on new tracks', async (t) => {
  const { people } = await ward(t, ['local', 'rpc'])
  const [a, b] = people
  for (const person of [a, b]) {
    person.camera = person.rtc.camera()
    person.camera.getAudioTracks()[0].enabled = false
  }
  const one = await cero.calls.dial(a.room, { stream: a.camera })
  const two = await cero.calls.dial(b.room, { stream: b.camera })
  await linked(one, 1)
  await linked(two, 1)
  for (const { camera } of [a, b]) {
    t.is(camera.getAudioTracks()[0].enabled, false, 'a dial turns no microphone on')
  }
  // off from the first row: no moment where the others see a microphone that sends nothing as on
  const [first] = (await cero.get(two.peers)).data
  t.alike([first.audio, first.video], [false, true], 'and shows it muted to the others')
  t.is((await cero.get(two.audio)).data, false, 'and to itself, in the UI')
  t.is((await cero.get(one.audio)).data, false)

  await cero.calls.mute(one.video)
  const other = a.rtc.camera()
  other.getAudioTracks()[0].enabled = false
  await cero.calls.share(one, other)
  t.is(other.getAudioTracks()[0].enabled, false, 'nor does a share')
  t.is(
    other.getVideoTracks()[0].enabled,
    false,
    'and the muted camera stays muted on the new track'
  )
  await cero.calls.mute(one.video, false)
  t.is(other.getVideoTracks()[0].enabled, true, 'an unmute turns its lane on')
  await linked(two, 1)
  quiet(t, people)
})

test('media: a lane goes out only while its row shows it on: a ring on an open line keeps a shared screen, a flag turned off anywhere stops the track', async (t) => {
  const { people } = await ward(t, ['local', 'rpc'])
  const [a, b] = people
  const one = await cero.calls.dial(a.room, { stream: a.rtc.camera() })
  const two = await cero.calls.dial(b.room, { stream: b.rtc.camera() })
  await linked(one, 1)
  await linked(two, 1)
  const sent = (person, i) => person.rtc.pcs[0].transceivers[i].sender.track

  const screen = a.rtc.screen()
  await cero.calls.share(one.screen, screen)
  await waitUntil(() => sent(a, 2) === screen.getVideoTracks()[0])
  t.is(await cero.calls.dial(a.room, { to: [b.me.id] }), one, 'ringing one more is the same line')
  await waitUntil(async () => (await cero.get(two.peers)).data[0]?.screen)
  t.is((await cero.get(one.screen)).data, true, 'still shown as shared')
  t.is(sent(a, 2), screen.getVideoTracks()[0], 'and still sent')

  // the flag turned off by another writer of this device's row
  await cero.call(a.room.callLane, { lane: 'screen', on: false })
  await waitUntil(() => sent(a, 2) === null)
  t.pass('a screen whose flag went off is no longer sent')

  // the worker of a UI takes its screen down: the UI holds the screen
  const theirs = worker(b, two)
  const shown = b.rtc.screen()
  await cero.calls.share(two.screen, shown)
  await waitUntil(() => sent(b, 2) === shown.getVideoTracks()[0])
  t.exception(() => cero.calls.share(two.screen), /INVALID/, 'stopping requires an explicit null')
  t.is(sent(b, 2), shown.getVideoTracks()[0], 'an invalid share keeps the current screen')
  await cero.calls.share(theirs.screen, null)
  await waitUntil(() => sent(b, 2) === null)
  t.is(
    (await cero.get(two.screen)).data,
    false,
    'a screen taken down in the worker is no longer sent'
  )

  // the worker of a UI mutes: the UI holds the microphone
  await cero.calls.mute(theirs.audio)
  await waitUntil(() => sent(b, 0) === null)
  t.pass('a microphone muted in the worker is no longer sent by the UI')
  await cero.calls.mute(theirs.audio, false)
  await waitUntil(() => sent(b, 0) !== null)
  t.pass('and sent again once its flag is on')
  quiet(t, people)
})

test('media: a screen shared shows as screen on the other side; the camera is replaced or stopped', async (t) => {
  const { people } = await ward(t, ['local', 'rpc'])
  const [a, b] = people
  const one = await cero.calls.dial(a.room, { stream: a.rtc.camera() })
  const two = await cero.calls.dial(b.room)
  await linked(one, 1)
  await linked(two, 1)
  const [pc] = a.rtc.pcs
  const lane = (i) => pc.transceivers[i].sender.track

  const screen = a.rtc.screen()
  await cero.calls.share(one.screen, screen)
  t.is(lane(2), screen.getVideoTracks()[0], 'the screen on its lane')
  const [seen] = await waitUntil(async () => {
    const { data } = await cero.get(two.peers)
    return data[0]?.screen && data
  })
  const [theirs] = b.rtc.pcs
  t.alike(seen.screen.getTracks(), [theirs.transceivers[2].receiver.track], 'their screen')
  t.ok(seen.stream, 'beside their camera')

  await cero.calls.share(one.screen, null)
  t.is(lane(2), null)
  await waitUntil(async () => (await cero.get(two.peers)).data[0]?.screen === null)
  t.pass('gone after sharing null')

  const other = a.rtc.camera()
  await cero.calls.share(one, other)
  t.alike([lane(0), lane(1)], other.getTracks(), 'another camera and microphone in their place')
  await cero.calls.share(one, null)
  t.alike([lane(0), lane(1)], [null, null], 'none')
  t.alike(
    other.getTracks().map((track) => track.enabled),
    [true, true],
    "the app's tracks stay as they are"
  )
  t.is(a.rtc.pcs.length, 1, 'all on the same connection')

  await t.exception(() => cero.calls.share(one.audio, screen), /INVALID/)
  await t.exception(() => cero.calls.share(a.room, screen), /INVALID/)
  await t.exception(() => cero.calls.share(one, 'camera'), /INVALID/)
  await t.exception(() => cero.calls.share(two.peers, null), /INVALID/)
  await t.exception(() => cero.calls.dial(b.room, { stream: 'camera' }), /INVALID/)
  await cero.calls.leave(one)
  await t.exception(() => cero.calls.share(one, other), /CLOSED/)
  await cero.calls.leave(two)
  await waitUntil(() => two.signal.aborted)
  await t.exception(() => cero.calls.share(two.screen, screen), /CLOSED/, 'in the UI too')
  quiet(t, people)
})

test('media: a device in the background shows RECONNECTING, and is rebuilt on the new port once back', async (t) => {
  const { people } = await ward(t, ['local', 'rpc'])
  const [a, b] = people
  const one = await cero.calls.dial(a.room, { stream: a.rtc.camera() })
  const two = await cero.calls.dial(b.room, { stream: b.rtc.camera() })
  await linked(one, 1)
  await linked(two, 1)
  const before = await portOf(a, one, b)
  const [first] = a.rtc.pcs

  await cero.suspend(b.me)
  const [away] = await waitUntil(async () => {
    const { data } = await cero.get(one.peers)
    return data[0]?.status === STATUS.RECONNECTING && data
  })
  t.is(away.id, b.device, 'still on the call')
  t.is(away.stream, null, 'with no media')
  t.is(away.status, STATUS.RECONNECTING, 'reached before: it is coming back')
  t.ok(first.closed, 'its connection closed while there is no port for it')
  t.absent(worker(a, one)._signals.has(b.device), 'and what it sent on that port is let go')

  await cero.resume(b.me)
  const [back] = await linked(one, 1)
  t.is(back.status, STATUS.CONNECTED, 'reached again')
  await linked(two, 1)
  const after = await portOf(a, one, b)
  t.not(after, before, 'a new port')
  const [now] = open(a.rtc)
  t.not(now, first, 'a new connection')
  t.is(open(a.rtc).length, 1)
  t.is(routed(now)[0].port, after, 'routed to the new port')
  t.is(open(b.rtc).length, 1, 'on the other side too')

  const line = worker(a, one)
  t.ok(
    [...line._signals.values()].every((signal) => signal.port === after),
    'what came on the old port is let go'
  )
  const theirs = worker(b, two)
  const last = () => theirs._signals.get(a.device).sent
  const heard = last().seq
  // an answer on an answered connection: carried, and ignored by the UI
  const again = (sdp) => ({ type: 'answer', sdp })
  line.send(b.device, before, again('old'))
  line.send(b.device, after, again('new'))
  await waitUntil(() => last().sdp === 'new')
  t.is(last().seq, heard + 1, 'a signal for the old port is dropped, one for the new one goes')
  for (let i = 0; i < 40; i++) line.send(b.device, after, again(`n${i}`))
  await waitUntil(() => last().sdp === 'n39')
  t.is(theirs._signals.size, 1, 'the last a device sent is all that waits for the UI')
  quiet(t, people)
})

test('media: an offer that reaches the worker before its UI knows the device is applied once it does', async (t) => {
  const { people } = await ward(t, ['rpc', 'rpc'])
  const [offerer, answerer] = [...people].sort((x, y) => (x.device > y.device ? -1 : 1))
  await cero.calls.dial(offerer.room, { stream: offerer.rtc.camera() })

  // the answerer's UI hears of its line only once the offer is in its worker
  let release = null
  const held = new Promise((resolve) => (release = resolve))
  const { rpc } = clientOf(answerer.me)
  const verb = rpc.verb.bind(rpc)
  rpc.verb = async (req) => {
    const res = await verb(req)
    if (req.verb === 'dial') await held
    return res
  }
  const dialing = cero.calls.dial(answerer.room, { stream: answerer.rtc.camera() })
  const opening = await waitUntil(() => answerer.server.me.device.calls.lines.get(answerer.room.id))
  const theirs = await opening
  await waitUntil(() => theirs._signals.get(offerer.device)?.sent.type === 'offer')
  t.is(answerer.rtc.pcs.length, 0, 'no connection in the UI yet')
  release()

  const line = await dialing
  await linked(line, 1)
  const [pc] = answerer.rtc.pcs
  t.is(pc.remotes[0].type, 'offer', 'the offer it missed is the one it answered')
  t.is(answerer.rtc.pcs.length, 1)
  quiet(t, people)
})

test('media: a second offer on an answered connection rebuilds it, a second answer is ignored', async (t) => {
  const { people } = await ward(t, ['local', 'rpc'])
  const [offerer, answerer] = [...people].sort((x, y) => (x.device > y.device ? -1 : 1))
  const one = await cero.calls.dial(offerer.room, { stream: offerer.rtc.camera() })
  const two = await cero.calls.dial(answerer.room, { stream: answerer.rtc.camera() })
  await linked(one, 1)
  await linked(two, 1)
  const [first] = answerer.rtc.pcs
  const [mine] = offerer.rtc.pcs

  // the offering side starting over, as a UI that lost its connection does
  const fresh = new (webrtc().RTCPeerConnection)()
  for (const kind of ['audio', 'video', 'video']) {
    fresh.addTransceiver(kind, { direction: 'sendrecv' })
  }
  const offer = await fresh.createOffer()
  const line = worker(offerer, one)
  const port = await portOf(offerer, one, answerer)
  const answered = () => line._signals.get(answerer.device).sent.seq
  const once = answered()
  line.send(answerer.device, port, offer)

  await waitUntil(() => answerer.rtc.pcs.length === 2 && answerer.rtc.pcs[1].localDescription)
  const [, next] = answerer.rtc.pcs
  t.ok(first.closed, 'the answered connection closed')
  t.is(next.remotes[0].sdp.includes(`u${fresh.port}`), true, 'the new one took the new offer')
  t.is(next.localDescription.type, 'answer', 'and answered it')
  await waitUntil(() => answered() > once)
  t.is(mine.remotes.length, 1, 'the offerer set one answer, the second one is ignored')
  await linked(two, 1)
  quiet(t, people)
})

test('media: end closes every connection on every device; a closed line opens none', async (t) => {
  const { people } = await ward(t, ['local', 'rpc', 'rpc'])
  const lines = []
  for (const person of people) {
    lines.push(await cero.calls.dial(person.room, { stream: person.rtc.camera() }))
  }
  for (const line of lines) await linked(line, 2)

  const [a, b, c] = people
  const closing = cero.calls.leave(lines[1])
  t.alike(open(b.rtc), [], 'a close drops its connections at once')
  await closing
  await linked(lines[0], 1)
  await cero.calls.mute(lines[0].audio)
  t.alike(open(b.rtc), [], 'and nothing after it opens one')

  // the UI that ends it: its connections are closed as its line closes
  const ending = new Promise((resolve) => {
    lines[2].signal.addEventListener('abort', () => resolve(open(c.rtc).length))
  })
  await cero.calls.end(lines[2])
  t.is(await ending, 0, 'its connections close with the line')
  await waitUntil(() => lines.every((line) => line.signal.aborted))
  for (const { rtc } of people) t.alike(open(rtc), [], 'every connection closed')
  t.is(a.rtc.pcs.length + c.rtc.pcs.length, 4, 'and none was made over')
  quiet(t, people)
})

test('media: a device on two calls at once, each on its own key pair', async (t) => {
  const testnet = await makeTestnet(t)
  const { people } = await ward(t, ['local', 'rpc'], testnet)
  const [a, b] = people
  const c = await device(t, testnet, 'rpc')
  const lobby = await cero.open(a.me.room, { name: 'lobby' })
  c.room = await cero.open(c.me.room, { invite: await cero.invite(lobby) })
  await waitUntil(() => worker(c, c.room).database.writable)
  await waitUntil(async () => (await cero.get(lobby.members, c.me.id)).data)

  const one = await cero.calls.dial(a.room, { stream: a.rtc.camera() })
  const two = await cero.calls.dial(lobby, { stream: a.rtc.camera() })
  await cero.calls.dial(b.room)
  await cero.calls.dial(c.room)
  const [ward1] = await linked(one, 1)
  const [lobby1] = await linked(two, 1)
  t.is(ward1.memberId, b.me.id, 'one call')
  t.is(lobby1.memberId, c.me.id, 'and the other')
  t.is(open(a.rtc).length, 2, 'a connection on each')

  const keys = []
  for (const [room, line] of [
    [a.room, one],
    [lobby, two]
  ]) {
    keys.push((await cero.get(room.participants, line._device)).data.key)
  }
  t.not(keys[0], keys[1], 'a key pair for each')
  const closing = cero.calls.leave(two)
  t.is(
    open(a.rtc).length,
    1,
    "a close drops its line's connection at once, the other call keeps its own"
  )
  await closing
  quiet(t, [...people, c])
})

test('media: three devices on one call each hold the two others, and a screen shared before one joins reaches it', async (t) => {
  const { people } = await ward(t, ['local', 'rpc', 'rpc'])
  const [a, b, c] = people
  const one = await cero.calls.dial(a.room, { stream: a.rtc.camera() })
  const two = await cero.calls.dial(b.room, { stream: b.rtc.camera() })
  await linked(one, 1)
  await cero.calls.share(one.screen, a.rtc.screen())
  const three = await cero.calls.dial(c.room, { stream: c.rtc.camera() })
  for (const line of [one, two, three]) await linked(line, 2)

  for (const person of people) t.is(open(person.rtc).length, 2, 'two connections each')
  const offers = people.flatMap((person) =>
    person.rtc.pcs.filter((pc) => pc.localDescription.type === 'offer').map(() => person.device)
  )
  const ids = people.map((person) => person.device).sort()
  t.alike(offers.sort(), [ids[1], ids[2], ids[2]], 'one offer for each pair, from its higher id')
  await waitUntil(async () => {
    const { data } = await cero.get(three.peers)
    return data.some((peer) => peer.id === a.device && peer.screen)
  })
  t.pass('the screen reached the one who joined after it was shared')
  quiet(t, people)
})

test('media: six devices on one call each hold the five others, and still do after one leaves and comes back', async (t) => {
  const { people } = await ward(t, ['local', 'rpc', 'local', 'rpc', 'local', 'rpc'])
  for (const person of people) {
    person.camera = person.rtc.camera()
    person.line = await cero.calls.dial(person.room, { stream: person.camera })
  }
  // each device on the call holds a connection with media to every other, offered by the higher id
  const held = async (on) => {
    const n = on.length - 1
    for (const person of on) {
      await linked(person.line, n)
      await waitUntil(() => open(person.rtc).length === n)
      t.is(worker(person, person.line)._call.connections.size, n, `${n} links in the worker`)
    }
    const ids = on.map((person) => person.device).sort()
    for (const person of on) {
      const offers = open(person.rtc).filter((pc) => pc.localDescription?.type === 'offer')
      t.is(offers.length, ids.indexOf(person.device), 'an offer to each lower id')
    }
  }
  await held(people)
  t.pass('five connections with media each')

  const [, b] = people
  const closing = cero.calls.leave(b.line)
  t.alike(open(b.rtc), [], 'its connections close with its line')
  await closing
  await held(people.filter((person) => person !== b))
  t.pass('the others hold four')
  b.line = await cero.calls.dial(b.room, { stream: b.camera })
  await held(people)
  t.pass('back, five each again')
  quiet(t, people)
})

// a fixed-seed generator: the same seed gives the same numbers, each below n
function random(seed) {
  return (n) => {
    seed = (seed + 0x6d2b79f5) | 0
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) % n
  }
}

// what a step does to a device, and to the flags its row then shows
const moves = {
  'mute audio': async (p) => {
    await cero.calls.mute(p.line.audio)
    p.flags.audio = false
  },
  'unmute audio': async (p) => {
    await cero.calls.mute(p.line.audio, false)
    p.flags.audio = true
  },
  'mute video': async (p) => {
    await cero.calls.mute(p.line.video)
    p.flags.video = false
  },
  'unmute video': async (p) => {
    await cero.calls.mute(p.line.video, false)
    p.flags.video = true
  },
  share: async (p) => {
    p.screen = p.rtc.screen()
    await cero.calls.share(p.line.screen, p.screen)
    p.flags.screen = true
  },
  unshare: async (p) => {
    await cero.calls.share(p.line.screen, null)
    p.flags.screen = false
  },
  suspend: (p) => cero.suspend(p.me),
  resume: (p) => cero.resume(p.me),
  // on the same camera: its mutes stay on its tracks, and a new line shares no screen
  redial: async (p) => {
    await cero.calls.leave(p.line)
    p.line = await cero.calls.dial(p.room, { stream: p.camera })
    p.held.push(worker(p, p.line))
    p.flags.screen = false
  }
}

// 40 to 60 steps, each on one of n devices; a suspended device only resumes, and every one ends awake
function storm(seed, n) {
  const pick = random(seed)
  const names = Object.keys(moves).filter((name) => name !== 'resume')
  const asleep = new Array(n).fill(false)
  const steps = []
  for (let i = 40 + pick(21); i > 0; i--) {
    const who = pick(n)
    const what = asleep[who] ? 'resume' : names[pick(names.length)]
    asleep[who] = what === 'suspend'
    steps.push([who, what])
  }
  for (const [who, on] of asleep.entries()) if (on) steps.push([who, 'resume'])
  return steps
}

// what fn reads, once it equals want or the wait is over
async function settled(fn, want) {
  const same = async () => JSON.stringify(await fn()) === JSON.stringify(want)
  await waitUntil(same).catch(() => {})
  return fn()
}

test('media: a storm of mutes, shares, suspends and redials on three devices settles', async (t) => {
  const seed = 0x5eed
  const steps = storm(seed, 3)
  t.alike(storm(seed, 3), steps, 'the same seed, the same steps')
  t.comment(`seed ${seed}: ${steps.map(([who, what]) => `${who} ${what}`).join(', ')}`)
  const { people } = await ward(t, ['local', 'rpc', 'rpc'])
  for (const p of people) {
    p.camera = p.rtc.camera()
    p.screen = null
    p.flags = { audio: true, video: true, screen: false }
    p.line = await cero.calls.dial(p.room, { stream: p.camera })
    p.held = [worker(p, p.line)]
  }
  for (const { line } of people) await linked(line, 2)

  for (const [who, what] of steps) await moves[what](people[who])

  for (const { line } of people) await linked(line, 2)
  t.pass('each line lists the two others, connected, with their streams')
  const rows = await Promise.all(
    people.map(async (p) => {
      const { data } = await cero.get(p.room.participants, p.device)
      return { audio: data.audio, video: data.video, screen: data.screen }
    })
  )
  t.alike(
    rows,
    people.map((p) => p.flags),
    'each row shows what its device did last'
  )

  const shown = () =>
    Promise.all(
      people.map(async (p) => {
        const { data } = await cero.get(p.line.peers)
        return data
          .map(({ id, audio, video, sharing, status, stream, screen }) => ({
            id,
            audio,
            video,
            screen: sharing,
            status,
            media: !!stream && !!screen === sharing
          }))
          .sort((x, y) => (x.id < y.id ? -1 : 1))
      })
    )
  const want = people.map((p) =>
    people
      .map((q, i) => ({ id: q.device, ...rows[i], status: STATUS.CONNECTED, media: true }))
      .filter(({ id }) => id !== p.device)
      .sort((x, y) => (x.id < y.id ? -1 : 1))
  )
  t.alike(await settled(shown, want), want, 'every device shows the flags of the rows')

  // a lane goes out only while its row shows it on, on a track that is on
  const sent = () =>
    people.map((p) =>
      [...p.line._media._conns.values()].map(({ pc }) =>
        pc.transceivers.map(({ sender }) => sender.track && [sender.track.id, sender.track.enabled])
      )
    )
  const sends = people.map((p, i) => {
    const [mic] = p.camera.getAudioTracks()
    const [cam] = p.camera.getVideoTracks()
    const screen = p.screen?.getVideoTracks()[0]
    const lanes = [rows[i].audio && mic, rows[i].video && cam, rows[i].screen && screen]
    const on = lanes.map((track) => (track ? [track.id, true] : null))
    return [on, on]
  })
  t.alike(await settled(sent, sends), sends, 'each device sends what its row shows')

  for (const p of people) {
    const others = people.filter((q) => q !== p)
    const conns = [...p.line._media._conns.values()]
    t.alike(
      conns.map((conn) => conn.id).sort(),
      others.map((q) => q.device).sort(),
      'a WebRTC connection to each other device on the call'
    )
    t.ok(
      open(p.rtc).length === 2 && open(p.rtc).every((pc) => conns.some((conn) => conn.pc === pc)),
      'and no other open'
    )
    const keys = []
    for (const q of others) {
      keys.push(hex((await cero.get(p.room.participants, q.device)).data.key))
    }
    const { _call: call } = worker(p, p.line)
    t.alike([...call.connections.keys()].sort(), keys.sort(), 'the worker links to each by its key')
    const closed = p.held.slice(0, -1)
    await waitUntil(() => closed.every((line) => line._call.closed))
    t.ok(
      closed.every((line) => line._call.connections.size === 0),
      'and a line it closed links to none'
    )
  }
  quiet(t, people)
})

test('media: an offer with other lanes than the three is refused, and the line goes on', async (t) => {
  const thrown = uncaught(t)
  const { people } = await ward(t, ['local', 'rpc'])
  const [offerer, answerer] = [...people].sort((x, y) => (x.device > y.device ? -1 : 1))
  const one = await cero.calls.dial(offerer.room, { stream: offerer.rtc.camera() })
  const two = await cero.calls.dial(answerer.room, { stream: answerer.rtc.camera() })
  await linked(one, 1)
  await linked(two, 1)

  const fresh = new (webrtc().RTCPeerConnection)()
  for (const kind of ['audio', 'video', 'video']) {
    fresh.addTransceiver(kind, { direction: 'sendrecv' })
  }
  const offer = await fresh.createOffer()
  offer.sdp = offer.sdp.replace('a=mid:1', 'a=mid:b')
  const port = await portOf(offerer, one, answerer)
  worker(offerer, one).send(answerer.device, port, offer)
  await waitUntil(() => answerer.errors.length === 1)
  t.ok(/lane/.test(answerer.errors[0].message), 'the offer is refused, and the app told')
  t.is(answerer.rtc.pcs.at(-1).localDescription, null, 'and never answered')

  await cero.calls.mute(two.audio)
  await waitUntil(async () => (await cero.get(one.peers)).data[0]?.audio === false)
  t.pass('a mute still reaches every device')
  t.alike(thrown, [], 'nothing thrown uncaught')
  t.alike(offerer.errors, [])
})

test('media: a second dial in the same UI gives the same line and makes no connection', async (t) => {
  const { people } = await ward(t, ['rpc', 'local'])
  const [a, b] = people
  const one = await cero.calls.dial(a.room, { stream: a.rtc.camera() })
  const two = await cero.calls.dial(b.room, { stream: b.rtc.camera() })
  await linked(one, 1)
  await linked(two, 1)

  const [more, again] = await Promise.all([
    cero.calls.dial(a.room),
    cero.calls.dial(a.room, { to: [b.me.id] })
  ])
  t.is(more, one, 'the same line')
  t.is(again, one, 'with to as well')
  // a round trip through both workers: a connection made by the dials would show by now
  await cero.calls.mute(one.video)
  await waitUntil(async () => (await cero.get(two.peers)).data[0]?.video === false)
  t.is(a.rtc.pcs.length, 1, 'one connection in the UI')
  t.is(b.rtc.pcs.length, 1)
  await linked(two, 1)
  quiet(t, people)
})

test('media: a line that closed answers as closed in the UI, and closing it again leaves the next call alone', async (t) => {
  const { people } = await ward(t, ['rpc', 'local'])
  const [a, b] = people
  const first = await cero.calls.dial(a.room, { stream: a.rtc.camera() })
  const theirs = await cero.calls.dial(b.room, { stream: b.rtc.camera() })
  await linked(first, 1)
  await linked(theirs, 1)
  await cero.calls.end(theirs)
  await waitUntil(() => first.signal.aborted && theirs.signal.aborted)
  t.alike((await cero.get(theirs.peers)).data, [], 'no peers in the worker')
  t.alike((await cero.get(first.peers)).data, [], 'and none over RPC')
  await t.exception(() => cero.calls.mute(first.audio), /CLOSED/)
  await t.exception(() => cero.calls.end(first), /CLOSED/)

  const second = await cero.calls.dial(a.room, { stream: a.rtc.camera() })
  t.not(second.id, first.id, 'each dial has its own id')
  const again = await cero.calls.dial(b.room, { stream: b.rtc.camera() })
  await linked(second, 1)
  await linked(again, 1)
  await cero.calls.leave(first)
  // a round trip through both workers: a line the close took would be gone by now
  await cero.calls.mute(second.audio)
  await waitUntil(async () => (await cero.get(again.peers)).data[0]?.audio === false)
  t.absent(second.signal.aborted, 'the new line is open')
  await linked(again, 1)
  quiet(t, people)
})

test('media: a connection whose answer never comes is offered again at its deadline', async (t) => {
  const was = { ...DURATIONS }
  Object.assign(DURATIONS, { deadline: 300, grace: 300 })
  t.teardown(() => Object.assign(DURATIONS, was))
  const { people } = await ward(t, ['local', 'rpc'])
  const [offerer, answerer] = [...people].sort((x, y) => (x.device > y.device ? -1 : 1))
  const two = await cero.calls.dial(answerer.room, { stream: answerer.rtc.camera() })
  // the first answer is lost on its way
  const line = worker(answerer, two)
  const signal = line.send.bind(line)
  let sent = 0
  line.send = (id, port, data) => (sent++ ? signal(id, port, data) : undefined)
  const one = await cero.calls.dial(offerer.room, { stream: offerer.rtc.camera() })
  await linked(one, 1)
  await linked(two, 1)
  t.is(offerer.rtc.pcs.length, 2, 'the side that offers started over once, and it connected')
  quiet(t, people)
})

test('media: a connection that fails is offered again by the side that offers', async (t) => {
  const { people } = await ward(t, ['local', 'rpc'])
  const [offerer, answerer] = [...people].sort((x, y) => (x.device > y.device ? -1 : 1))
  const one = await cero.calls.dial(offerer.room, { stream: offerer.rtc.camera() })
  const two = await cero.calls.dial(answerer.room, { stream: answerer.rtc.camera() })
  await linked(one, 1)
  await linked(two, 1)
  const [lost] = offerer.rtc.pcs
  const [first] = answerer.rtc.pcs

  // the answering side's failure alone starts nothing: the offer comes from the other
  first.state('failed')
  lost.state('failed')
  await waitUntil(() => offerer.rtc.pcs.length === 2 && answerer.rtc.pcs.length === 2)
  t.ok(lost.closed && first.closed, 'both sides closed the one that failed')
  t.is(offerer.rtc.pcs[1].localDescription.type, 'offer', 'the same side offers')
  await linked(one, 1)
  await linked(two, 1)
  t.is(offerer.rtc.pcs.length + answerer.rtc.pcs.length, 4, 'one new connection each')
  quiet(t, people)
})

test('media: what a device sent goes with its row, when the row goes before its connection does', async (t) => {
  const { people } = await ward(t, ['local', 'rpc'])
  const [a, b] = people
  const one = await cero.calls.dial(a.room, { stream: a.rtc.camera() })
  const two = await cero.calls.dial(b.room, { stream: b.rtc.camera() })
  await linked(one, 1)
  await linked(two, 1)
  const held = worker(a, one)
  t.ok(held._signals.has(b.device), 'what b sent waits for the UI')
  // removed from the room: its row goes here first, and this side closes the connection
  await cero.del(a.room.members, b.me.id)
  await waitUntil(() => held._call.peers.size === 0)
  t.is(held._signals.size, 0, 'nothing of b is kept')
  t.alike(a.errors, [])
})

test('media: a UI that starts over on its row stays muted where the row is, and shares no screen', async (t) => {
  const testnet = await makeTestnet(t)
  const dir = await t.tmp()
  const rtc = webrtc()
  const opts = { bootstrap: testnet.bootstrap, extensions, webrtc: rtc }
  let a = await cero(dir, spec, opts)
  t.teardown(() => a.close().catch(() => {}), { order: 5 })
  const room = await cero.open(a.room, { name: 'ward' })
  const b = await device(t, testnet, 'rpc')
  b.room = await cero.open(b.me.room, { invite: await cero.invite(room) })
  await waitUntil(() => worker(b, b.room).database.writable)
  await waitUntil(async () => (await cero.get(room.members, b.me.id)).data)
  const one = await cero.calls.dial(room, { stream: rtc.camera() })
  const two = await cero.calls.dial(b.room, { stream: b.rtc.camera() })
  await linked(one, 1)
  await linked(two, 1)
  await cero.calls.mute(one.audio)
  await cero.calls.share(one.screen, rtc.screen())
  await waitUntil(async () => {
    const [peer] = (await cero.get(two.peers)).data
    return peer?.audio === false && peer.sharing && peer.screen
  })

  await crashed(a)
  a = await cero(dir, spec, opts)
  const back = await cero.open(a.room, { id: room.id })
  const camera = rtc.camera()
  const line = await cero.calls.dial(back, { stream: camera })
  await linked(line, 1)
  const pc = open(rtc).at(-1)
  await waitUntil(() => pc.transceivers[0].sender.track === null)
  t.pass('no microphone is sent, as its row shows it muted')
  t.is(pc.transceivers[1].sender.track, camera.getVideoTracks()[0], 'the camera is sent')
  const [seen] = await waitUntil(async () => {
    const { data } = await cero.get(two.peers)
    return data[0]?.sharing === false && data
  })
  t.is(seen.audio, false, 'the others still see it muted')
  t.is(seen.screen, null, 'and the screen it shared before is taken down')
})

test('media: a verb on its way as the line closes finds it closed, and the worker lets the line go once the UI has', async (t) => {
  const { people } = await ward(t, ['rpc', 'local'])
  const [a, b] = people
  const one = await cero.calls.dial(a.room, { stream: a.rtc.camera() })
  const two = await cero.calls.dial(b.room, { stream: b.rtc.camera() })
  await linked(one, 1)
  await linked(two, 1)

  // the UI's word that it let the line go, held back
  const { rpc } = clientOf(a.me)
  const verb = rpc.verb.bind(rpc)
  let release = null
  const gate = new Promise((resolve) => (release = resolve))
  rpc.verb = async (req) => {
    if (req.verb === 'close') await gate
    return verb(req)
  }
  await cero.calls.end(two)
  await waitUntil(() => one.signal.aborted)
  t.ok(a.server.contexts.has(one.id), 'the worker still has the line')
  const asked = (name, ...args) => clientOf(one).verb(one, name, [null, false, ...args])
  await t.exception(
    () => asked('lane', 'audio', false),
    /CLOSED/,
    'a mute on its way finds it closed'
  )
  const late = { type: 'answer', sdp: 'late' }
  await t.execution(() => asked('signal', b.device, 1, late), 'a signal on its way is dropped')
  release()
  await waitUntil(() => !a.server.contexts.has(one.id))
  t.pass('and lets it go once the UI has')
  quiet(t, people)
})

test('media: a device that speaks shows its level on every other, 1, 2 or 3 by how loud, and muted listeners read nothing', async (t) => {
  sampling(t, { sample: 10 })
  const { people } = await ward(t, ['rpc', 'local', 'rpc', 'worker'])
  const [a, b, c, w] = people
  const lines = [await cero.calls.dial(a.room, { stream: a.rtc.camera() })]
  for (const p of [b, c]) {
    const camera = p.rtc.camera()
    camera.getAudioTracks()[0].enabled = false
    lines.push(await cero.calls.dial(p.room, { stream: camera }))
  }
  lines.push(await cero.calls.dial(w.room))
  const levels = () =>
    Promise.all(
      lines.slice(1).map(async (line) => {
        const { data } = await cero.get(line.peers)
        return data.find((peer) => peer.id === a.device)?.level
      })
    )
  for (const [sound, level] of [
    [0.02, 1],
    [0.1, 2],
    [0.3, 3],
    [0, 0]
  ]) {
    a.rtc.level = sound
    await waitUntil(async () => (await levels()).every((seen) => seen === level))
    t.pass(
      `a microphone at ${sound} shows as ${level} on a device in process, over RPC and in a worker`
    )
  }
  t.ok(a.rtc.read > 0, 'the one who speaks reads its microphone')
  t.is(b.rtc.read + c.rtc.read, 0, 'the muted listeners take no reading')
  quiet(t, people)
})

test('media: its own level rises at once, falls a step a reading, holds at 1, then 0, and is said only as it moves', async (t) => {
  // a hold of five rounds
  sampling(t, { sample: 10, hold: 50 })
  const rtc = webrtc()
  const { media, said } = up(rtc)
  t.teardown(() => media.close())
  rtc.level = 0.3
  await waitUntil(() => said.length === 1)
  t.is(said[0][0], 3, 'a loud voice says 3 at once')
  const at = rtc.read
  await waitUntil(() => rtc.read >= at + 5)
  t.is(said.length, 1, 'and nothing more while it stands')
  rtc.level = 0
  await waitUntil(() => said.at(-1)[0] === 0)
  const fall = said.slice(1)
  t.alike(
    fall.map(([level]) => level),
    [2, 1, 0],
    'down a step a reading'
  )
  t.alike(
    [fall[1][1] - fall[0][1], fall[2][1] - fall[1][1]],
    [1, 3],
    'and 1 holds through the hold'
  )
})

test('media: one reading a round, with twenty devices on the call as with one', async (t) => {
  sampling(t, { sample: 10 })
  const rtc = webrtc()
  const ids = Array.from({ length: 20 }, (_, i) => `a${String(i).padStart(2, '0')}`)
  const { media } = up(rtc, ids)
  t.teardown(() => media.close())
  t.is(rtc.pcs.length, 20, 'a connection to each')
  await waitUntil(() => media._round >= 10)
  t.is(rtc.read, media._round, 'and one reading each round')
})

test('media: a muted microphone says 0 once and is not read; unmuted, it speaks again', async (t) => {
  sampling(t, { sample: 10 })
  const rtc = webrtc()
  const { media, said } = up(rtc)
  t.teardown(() => media.close())
  rtc.level = 0.1
  await waitUntil(() => said.at(-1)?.[0] === 2)
  media.lane('audio', false)
  await waitUntil(() => media._sampling === null)
  t.alike(
    said.map(([level]) => level),
    [2, 0],
    'muted, it says 0 once, and nothing is read'
  )
  media.lane('audio', true)
  await waitUntil(() => said.at(-1)[0] === 2)
  t.pass('unmuted, it speaks again')
  const row = (audio) => ({
    self: { id: 'z', audio, video: true, screen: false },
    peers: [{ id: 'a', port: 1 }]
  })
  media.update(row(false))
  await waitUntil(() => media._sampling === null && said.at(-1)[0] === 0)
  media.update(row(true))
  await waitUntil(() => said.at(-1)[0] === 2)
  t.pass('so does a microphone its row shows muted, and on again')
  const camera = media.camera
  media.share(null)
  await waitUntil(() => media._sampling === null && said.at(-1)[0] === 0)
  media.share(camera)
  await waitUntil(() => said.at(-1)[0] === 2)
  t.pass('and one taken away, and shared again')
})

test('media: the microphone is read from its audio sender where it can, else its connection, from audioLevel without totals; statistics that fail or are missing say nothing', async (t) => {
  sampling(t, { sample: 10 })
  const senders = webrtc({ senders: true })
  const one = up(senders)
  senders.level = 0.1
  await waitUntil(() => one.said.length === 1)
  t.is(senders.by, 'sender', 'the audio sender, where it reads its own statistics')
  one.media.close()

  const level = webrtc({ stats: 'level' })
  const two = up(level)
  level.level = 0.1
  await waitUntil(() => two.said.at(-1)?.[0] === 2)
  t.is(level.by, 'pc', 'else the connection, from audioLevel')
  two.media.close()

  const none = webrtc({ stats: 'none' })
  const three = up(none)
  t.is(three.media._sampling, null, 'with no statistics, nothing is read')
  three.media.close()

  const failing = webrtc({ stats: 'fail' })
  const four = up(failing)
  failing.level = 0.3
  await waitUntil(() => failing.read >= 3)
  t.alike([four.said, four.errors], [[], []], 'statistics that fail say nothing and report nothing')
  four.media.close()
})

test('media: a reading that lands after close says nothing, and a close leaves no timer', async (t) => {
  // readings by hand only
  sampling(t, { sample: 60000 })
  const rtc = webrtc()
  const { media, said } = up(rtc)
  t.ok(media._sampling, 'a microphone on, with a device to hear it, is read')
  const from = media._source()
  await media._hear(from)
  rtc.level = 0.5
  const late = media._hear(from)
  media.close()
  await late
  t.alike(said, [], 'a reading that lands after close says nothing')
  t.is(media._sampling, null, 'and the close left no timer')
})

test('media: the level of a device whose connection drops, or that mutes, reads 0 at once, and 0 when it comes back silent', async (t) => {
  sampling(t, { sample: 10 })
  const { people } = await ward(t, ['local', 'rpc'])
  const [a, b] = people
  const one = await cero.calls.dial(a.room, { stream: a.rtc.camera() })
  const two = await cero.calls.dial(b.room, { stream: b.rtc.camera() })
  await linked(one, 1)
  await linked(two, 1)
  a.rtc.level = 0.1
  await waitUntil(async () => (await cero.get(two.peers)).data[0]?.level === 2)
  await cero.suspend(a.me)
  const [away] = await waitUntil(async () => {
    const { data } = await cero.get(two.peers)
    return data[0]?.status === STATUS.RECONNECTING && data
  })
  t.is(away.level, 0, 'its connection down, its level reads 0')
  // a connection gone is heard of apart from its port closing, whichever comes first: a level left from before it
  // reads 0 while the connection is down
  one._levels.set(b.device, 2)
  t.is(
    one._entry({ id: b.device, audio: true }).level,
    0,
    'and a level left from before reads 0 while it is down'
  )
  one._levels.delete(b.device)
  a.rtc.level = 0
  await cero.resume(a.me)
  await linked(two, 1)
  // its side may not have seen the drop: what is left of its fall and its hold at 1 runs first
  await waitUntil(async () => (await cero.get(two.peers)).data[0]?.level === 0)
  t.pass('back and silent, it reads 0')

  a.rtc.level = 0.1
  await waitUntil(async () => (await cero.get(two.peers)).data[0]?.level === 2)
  // a device that says no more, as a UI gone away: its row alone zeroes it
  one._media._onlevel = () => {}
  await cero.calls.mute(one.audio)
  const [muted] = await waitUntil(async () => {
    const { data } = await cero.get(two.peers)
    return data[0]?.audio === false && data
  })
  t.is(muted.level, 0, 'muted, it reads 0 as its row does')
  quiet(t, people)
})

test('media: the app hears of a level another sends at once, of those that follow once a round at most, and a level above 3 or from no device on the call changes nothing', async (t) => {
  const { people } = await ward(t, ['rpc', 'local'])
  const [a, b] = people
  const one = await cero.calls.dial(a.room, { stream: a.rtc.camera() })
  const two = await cero.calls.dial(b.room, { stream: b.rtc.camera() })
  await linked(one, 1)
  await linked(two, 1)
  const key = hex((await cero.get(b.room.participants, a.device)).data.key)
  let told = 0
  two._told.add(() => told++)
  two._voice(key, 3)
  t.is(told, 1, 'the first level, told at once')
  for (let i = 0; i < 200; i++) two._voice(key, 1 + (i % 3))
  t.is(told, 1, 'two hundred more in its round, nothing yet')
  await waitUntil(() => told > 1 && two._soon === null)
  t.is(told, 2, 'then told once')
  const level = async () => (await cero.get(two.peers)).data[0].level
  t.is(await level(), 2, 'the last of them')
  two._voice(key, 9)
  two._voice('00'.repeat(32), 1)
  t.is(two._soon, null, 'a level above 3, or from a key on no device of the call, tells nothing')
  t.is(await level(), 2, 'and shows nothing')
  two._voice(key, 1)
  await cero.calls.leave(two)
  t.is(two._soon, null, 'a close leaves no timer')
  quiet(t, people)
})

test('line.call follows the call, and a connected page follows media in the UI and in process', async (t) => {
  const { people } = await ward(t, ['rpc', 'local'])
  const [a, b] = people
  const one = await cero.calls.dial(a.room, { stream: a.rtc.camera() })
  const { data: first } = await cero.get(one.call)
  t.is(first.status, STATUS.RINGING)
  t.is(first.createdBy, a.me.id)
  t.alike(await cero.get(a.room.calls, first.id), { data: first })
  const calls = []
  const watching = cero.watch(one.call)
  watching.on('data', ({ data }) => calls.push(data))
  await waitUntil(() => calls.length)
  const two = await cero.calls.dial(b.room, { stream: b.rtc.camera() })
  await waitUntil(() => calls.at(-1)?.status === STATUS.ANSWERED)
  t.is(calls[0].status, STATUS.RINGING)
  t.is(calls.at(-1).createdBy, a.me.id)
  t.is(calls.at(-1).updatedBy, b.me.id)
  t.alike((await cero.get(two.call)).data, calls.at(-1))
  t.is((await cero.get(a.room.calls, { status: STATUS.RINGING })).size, 0)
  const query = Object.freeze({ status: STATUS.CONNECTED, limit: 1 })
  for (const [line, person] of [
    [one, a],
    [two, b]
  ]) {
    const [peer] = await linked(line, 1)
    const page = await cero.get(line.peers, query)
    t.alike(await cero.get(line.peers, { status: [STATUS.CONNECTED], limit: 1 }), page)
    t.is(page.data[0].stream, peer.stream)
    t.is(page.total, 1)
    const changes = []
    const stream = cero.watch(line.peers, { ...query, changes: true })
    stream.on('data', (value) => changes.push(...value.changes))
    await waitUntil(() => changes.length)
    person.rtc.pcs[0].state('disconnected')
    await waitUntil(() => changes.at(-1).next === null)
    t.is(changes.at(-1).prev.id, peer.id)
    t.is((await cero.get(line.peers, query)).size, 0)
    t.is((await cero.get(line.peers, peer.id)).data.status, STATUS.RECONNECTING)
    person.rtc.pcs[0].state('connected')
    await waitUntil(() => changes.at(-1).next?.id === peer.id)
    t.is(changes.at(-1).prev, null)
    t.is(changes[0].next.status, STATUS.CONNECTED)
    stream.destroy()
  }
  watching.destroy()
  await cero.calls.end(one)
  const past = await cero.get(a.room.calls, { status: STATUS.ENDED, limit: 1, total: true })
  t.is(past.data[0].id, first.id)
  t.is(past.total, 1)
  const next = await cero.calls.dial(a.room)
  const live = await cero.get(a.room.calls, { status: STATUS.RINGING, limit: 1 })
  t.alike(live.data, [(await cero.get(next.call)).data], 'filter before applying the limit')
  t.is(first.status, STATUS.RINGING)
  await cero.calls.end(next)
  t.is((await cero.get(a.room.calls, { status: STATUS.MISSED })).size, 1)
  quiet(t, people)
})

test('an answered watch reports entry and exit, while ongoing includes ringing', async (t) => {
  const { people } = await ward(t, ['rpc', 'local'])
  const [a, b] = people
  const ref = a.room.calls
  const { database } = b.room
  const paths = []
  const view = {
    updated: () => database.view.updated(),
    find(path, range) {
      paths.push(path)
      return database.view.find(path, range)
    }
  }
  const { ANSWERED, RINGING } = STATUS
  for (const status of [ANSWERED, [ANSWERED], [ANSWERED, ANSWERED], [ANSWERED, RINGING]]) {
    await database._read(view, 'calls', { status })
    t.is(paths.pop(), '@cero/calls-status', 'selects the call status index')
  }
  const empty = await database._read(view, 'calls', { status: [] })
  t.alike(empty, { data: [], size: 0, total: 0 })
  t.alike(paths, [], 'an empty status list reads no rows')
  const history = []
  const stream = cero.watch(ref, { status: [ANSWERED], changes: true })
  stream.on('data', (page) => history.push(page))
  await waitUntil(() => history.length)
  t.ok(history[0].reset)
  const line = await cero.calls.dial(a.room)
  const { data: call } = await cero.get(line.call)
  const ongoing = { status: [STATUS.RINGING, STATUS.ANSWERED] }
  t.alike(await cero.get(ref, ongoing), await cero.get(ref, { endedAt: 0 }))
  t.alike((await cero.get(ref, ongoing)).data, [call])
  await waitUntil(async () => (await cero.get(b.room.calls, call.id)).data)
  const other = await cero.calls.dial(b.room)
  await waitUntil(() => history.at(-1).size === 1)
  const answered = history.at(-1).data[0]
  for (const calls of [ref, b.room.calls]) {
    const query = { status: ANSWERED, limit: 1 }
    const page = await cero.get(calls, query)
    t.alike(await cero.get(calls, { ...query, status: [ANSWERED] }), page)
    t.is(page.total, null)
  }
  t.is(history.length, 2, 'ringing alone never triggered the answered watch')
  t.alike(history[1].changes, [{ prev: null, next: answered }])
  t.alike((await cero.get(ref, ongoing)).data, [answered])
  await cero.calls.end(other)
  await waitUntil(() => history.at(-1).size === 0)
  t.alike(history.at(-1).changes, [{ prev: answered, next: null }])
  t.is((await cero.get(ref, ongoing)).size, 0)
  t.ok((await cero.get(ref, call.id)).data.endedAt > 0)
  t.is(answered.endedAt, 0)
  stream.destroy()
  quiet(t, people)
})
