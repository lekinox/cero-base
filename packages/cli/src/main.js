import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import process from 'bare-process'
import tty from 'bare-tty'
import tui from 'bare-tui'
import { fileURLToPath } from 'bare-url'

import { read } from './files.js'
import { manual } from './manual.js'
import { checkVersion, follow, pear } from './pear.js'
import { Project } from './project.js'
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
  '-version': version,
  '-v': version
}
const START = (name) => `  Release ${name} with cero?`
const TAKE_OVER = (name) => `  Release ${name} from this computer from now on?
  Do this if the other computer is gone. The same people still have to sign,
  and they join again with a new invite.`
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
  console.error(`\n  ${explain(err)}\n`)
  process.exitCode = 1
}

async function byHand() {
  const project = open()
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
    await home.ready()
    await home.setName(name || (await askName(home.name || COMPUTER)))
    console.log(`\n  Others see you as ${home.name}\n`)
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
  const watch = (room, project) => new Session({ room, project, pear, seeds, dir })
  try {
    console.log('\n  Opening…')
    await Promise.all([checked, home.ready()])
    const list = await home.list()
    const here = code ? null : open()
    if (!home.name && (code || here)) {
      await home.setName(tty.isTTY(0) ? await askName(COMPUTER) : COMPUTER)
    }
    const { room, project } = await choose({ code, project: here, list, enter })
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
    if (!tty.isTTY(0) || !tty.isTTY(1)) return await serve(room, session, others)

    room.onchange = () => program?.send({ type: 'changed' })
    const { App } = await import('./app.js')
    const { createKey, createSignature, publicKey } = await import('./keys.js')
    session.key = await publicKey()
    await session.ready()
    if (session.signer && !room.has(session.key)) await room.addKey(session.key)
    others().catch(noop)
    const keypair = async () => {
      session.key = await createKey()
      await room.addKey(session.key)
    }
    const app = new App({ session, keypair, signature: createSignature, prompt })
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
      program = new tui.Program(app, { altScreen: false, ...terminal() })
      if (result) program.send(result)
      await program.run()
      program.input?.destroy()
      program.output?.destroy()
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
  if (await confirm(question(project.name))) {
    return { room: await enter({ name: project.name }), project }
  }
  if (found.length) return { room: found[0] }
  if (list.length) return choose({ list, enter })
  throw new Error('Nothing changed')
}

async function confirm(text) {
  return tty.isTTY(0) && (await prompt(`\n${text}\n\n  enter yes · esc no\n`)) === '\r'
}

async function askName(current) {
  console.log(`\n  What is your name? The others see it.\n  Press Enter to use ${current}\n`)
  const input = new tty.ReadStream(fs.openSync('/dev/tty', 'r'))
  try {
    const line = await new Promise((resolve) => input.once('data', resolve))
    return String(line).trim() || current
  } finally {
    input.destroy()
  }
}

async function pick(rooms) {
  if (rooms.length < 2 || !tty.isTTY(0)) return rooms.at(-1)
  const names = rooms.map(({ name }, i) => `  ${i + 1}  ${name}`).join('\n')
  const room = rooms[Number(await prompt(`\n  Which app?\n\n${names}\n`)) - 1]
  if (!room) throw new Error('No app was chosen')
  return room
}

async function prompt(text) {
  const input = new tty.ReadStream(fs.openSync('/dev/tty', 'r'))
  input.setRawMode(true)
  console.log(text)
  try {
    return String(await new Promise((resolve) => input.once('data', resolve)))
  } finally {
    input.setRawMode(false)
    input.destroy()
  }
}

function terminal() {
  if (os.platform() === 'win32') return {}
  const open = () => fs.openSync('/dev/tty', 'r+')
  return { input: new tty.ReadStream(open()), output: new tty.WriteStream(open()) }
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

function open() {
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
