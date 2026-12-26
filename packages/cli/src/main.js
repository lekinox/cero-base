import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import process from 'bare-process'
import tty from 'bare-tty'
import { fileURLToPath } from 'bare-url'

import { read } from './files.js'
import { manual } from './manual.js'
import { checkVersion, follow, pear } from './pear.js'
import { Project } from './project.js'
import { ask, show, wait } from './screen.js'
import { linkOf } from './signing.js'

const HELP = `
  cero               release your app, or sign and keep one online
  cero join <code>   join the people who release an app
  cero name          change the name others see
  cero manual        finish a release with Pear alone
  cero -v            show the version
`
const help = async () => console.log(HELP)
const version = async () => console.log(installed())
const commands = {
  join,
  name: rename,
  manual: byHand,
  help,
  '--help': help,
  '-h': help,
  '--version': version,
  '-v': version
}
const START = { text: 'Set up releases?' }
const TAKE_OVER = { text: 'Take over releases here?', note: 'Only if the other computer is gone' }
const QUIT = new Error('Closed')
const COMPUTER = os.hostname().replace(/\.local$/, '')
const SIGNALS = ['SIGHUP', 'SIGTERM']
const cwd = process.cwd()
const dir = process.env.CERO_HOME || path.join(os.homedir(), '.cero')
const [command, ...args] = process.argv.slice(2)

try {
  const run = command ? commands[command] : start
  if (!run) throw new Error(`Unknown command: ${command}\n${HELP}`)
  await run(...args)
} catch (err) {
  if (err !== QUIT) {
    console.error(`\n  ${explain(err)}\n`)
    process.exitCode = 1
  }
}

async function byHand() {
  const project = findProject()
  if (!project) throw new Error('Run this in the folder of your app')
  if (!project.multisig) throw new Error('Run this where the app has its pear.json')
  const link = await linkOf(pear, project.multisig)
  console.log(manual({ ...project, name: project.name, link, links: await project.links(link) }))
}

async function join(code) {
  if (!code) throw new Error('Add the code you were sent: cero join <code>')
  await start({ code })
}

async function rename(name) {
  if (!name && !tty.isTTY(0)) throw new Error('Run this in a terminal')
  const { Room } = await import('./room.js')
  const home = new Room({ dir })
  try {
    await wait(home.ready())
    await home.setName(name || (await askName(home.name || COMPUTER)))
    console.log(`\n  You are ${home.name}\n`)
  } finally {
    await home.close()
  }
}

async function start({ code } = {}) {
  const checked = checkVersion()
  const { Room } = await import('./room.js')
  const { Session } = await import('./session.js')
  const { Seeds } = await import('./seeds.js')
  let program = null
  const home = new Room({ dir })
  const seeds = new Seeds(follow)
  const rooms = []
  const enter = async (target) => {
    const room = new Room({ dir, me: home.me })
    rooms.push(room)
    await room.enter(target)
    return room
  }
  const open = (target) => wait(enter(target))
  const screen = tty.isTTY(0) && tty.isTTY(1)
  const watch = (room, project) => new Session({ room, project, pear, seeds, dir })
  try {
    if (!screen) console.log('\n  Opening…')
    await wait(Promise.all([checked, home.ready()]))
    const list = await home.list()
    const here = code ? null : findProject()
    if (!home.name && (code || here)) {
      await home.setName(screen ? await askName(COMPUTER) : COMPUTER)
    }
    const { room, project } = await choose({ code, project: here, list, enter: open })
    const session = watch(room, project)
    const keep = (other) => {
      const kept = watch(other)
      other.onchange = () => kept.sync().catch(noop)
      return kept.sync()
    }
    const others = async () => {
      for (const { id } of list) {
        if (rooms.some(({ room }) => room?.id === id)) continue
        await enter({ id }).then(keep).catch(noop)
      }
    }
    if (!screen) return await serve(room, session, others)

    room.onchange = () => program?.send({ type: 'changed' })
    const { App } = await import('./app.js')
    const { createKey, createSignature, publicKey } = await import('./keys.js')
    const prepare = async () => {
      session.key = await publicKey()
      await session.ready()
    }
    await wait(prepare())
    if (session.signer && !room.has(session.key)) await room.addKey(session.key)
    others().catch(noop)
    const keypair = async () => {
      session.key = await createKey()
      if (session.key) await room.addKey(session.key)
      return session.key
    }
    const app = new App({ session, keypair, signature: createSignature })
    const send = (msg) => program?.send(msg)
    let closed = false
    const close = () => {
      closed = true
      program?.quit()
    }
    for (const signal of SIGNALS) process.on(signal, close)
    refresh(send)
    let result = null
    do {
      const last = result
      await show(app, (opened) => {
        program = opened
        if (last) program.send(last)
      })
      program = null
      await app.running
      result = closed ? null : await app.leave()
    } while (result)
  } finally {
    program = null
    seeds.close()
    for (const room of rooms) await room.close()
    await home.close()
  }
}

async function choose({ code, project, list, enter }) {
  if (code) return { room: await enter({ invite: code }) }
  if (!project) {
    const picked = await pick(list)
    if (picked) return { room: await enter({ id: picked.id }) }
    throw new Error('Run this in the folder of your app')
  }
  const found = []
  for (const { id, name } of list) if (name === project.name) found.push(await enter({ id }))
  const mine = found.find((room) => room.owner)
  if (mine) return { room: mine, project }
  const question = project.multisig ? TAKE_OVER : START
  const first = !project.multisig && !list.length && tty.isTTY(0)
  if (first || (await confirm({ title: project.name, ...question }))) {
    return { room: await enter({ name: project.name }), project }
  }
  if (found.length) return { room: found[0] }
  if (list.length) return choose({ list, enter })
  throw QUIT
}

async function confirm(question) {
  return tty.isTTY(0) && ask({ ...question, hint: 'enter yes · esc no' })
}

async function pick(rooms) {
  if (rooms.length < 2 || !tty.isTTY(0)) return rooms.at(-1)
  const items = rooms.map(({ name }) => name)
  const at = await ask({ text: 'Which app?', items, hint: '↑↓ choose · enter open · esc quit' })
  if (at === null) throw QUIT
  return rooms[at]
}

async function askName(value) {
  const name = await ask({ text: 'Your name', value, hint: 'enter ok · esc quit' })
  if (!name) throw QUIT
  return name
}

async function serve(room, session, others) {
  room.onchange = () => session.sync().catch(noop)
  await session.ready()
  await others()
  console.log(`\n  Keeping your apps online`)
  await new Promise((resolve) => {
    for (const signal of ['SIGINT', ...SIGNALS]) process.once(signal, resolve)
  })
}

async function refresh(send) {
  const { update } = await import('./update.js')
  const latest = await update(installed()).catch(() => null)
  if (latest) send({ type: 'notice', text: `Updated to ${latest}. It opens next time.` })
}

function installed() {
  return read(fileURLToPath(new URL('../package.json', import.meta.url))).version
}

function findProject() {
  return fs.existsSync(path.join(cwd, 'package.json'))
    ? new Project({ dir: cwd, home: dir, pear })
    : null
}

function explain(err) {
  if (err.code === 'BEHIND') return 'Update first: npm install -g @cero-base/cli'
  if (err.code === 'TIMEOUT') return 'Nobody answered. Ask them to keep cero open, then try again.'
  if (err.code === 'INVALID_INVITE') return 'That code is not right'
  if (/could not be locked/.test(err.message)) return 'cero is already open on this computer'
  return err.message
}

function noop() {}
