import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import process from 'bare-process'
import tty from 'bare-tty'
import { fileURLToPath } from 'bare-url'

import { explain } from './errors.js'
import { read } from './files.js'
import { manual } from './manual.js'
import { checkVersion, follow, pear } from './pear.js'
import { findProject } from './project.js'
import { QUIT, Stage, leave, wait } from './screen.js'
import { linkOf } from './signing.js'

const HELP = `
  cero               everything is in here
  cero join <code>   join the people who release an app
  cero name <name>   change the name others see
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
  leave()
  if (err !== QUIT) {
    console.error(`\n  ${explain(err)}\n`)
    process.exitCode = 1
  }
}

async function byHand() {
  const project = here()
  if (!project) throw new Error('Run this in the folder of your app')
  if (!project.multisig) throw new Error('Run this where the app has its pear.json')
  const link = await linkOf(pear, project.multisig)
  console.log(manual({ ...project, name: project.name, link, links: await project.links(link) }))
}

async function join(code) {
  if (!code) throw new Error('Add the code you were sent: cero join <code>')
  await start({ code })
}

async function rename(...words) {
  let name = words.join(' ')
  if (!name && !tty.isTTY(0)) throw new Error('Run this in a terminal')
  const { Room } = await lazy('room')
  const home = new Room({ dir })
  try {
    await wait(home.ready())
    const value = home.name || COMPUTER
    name ||= await new Stage().ask({ text: 'Your name', value, hint: 'enter ok · esc quit' })
    if (!name) return
    await home.setName(name)
    leave()
    console.log(`\n  You are ${home.name}\n`)
  } finally {
    leave()
    await home.close()
  }
}

async function load() {
  await new Promise((resolve) => setTimeout(resolve))
  const checked = checkVersion()
  checked.catch(noop)
  const { Apps } = await lazy('apps')
  const { Keys } = await lazy('keys')
  const { Room } = await lazy('room')
  const { Seeds } = await lazy('seeds')
  const home = new Room({ dir, device: COMPUTER })
  const seeds = new Seeds(follow)
  const keys = new Keys()
  const apps = new Apps({ dir, home, keys, seeds })
  try {
    await Promise.all([checked, home.ready()])
    await apps.refresh()
  } catch (err) {
    await home.close()
    throw err
  }
  return { home, seeds, keys, apps }
}

async function start({ code } = {}) {
  const screen = tty.isTTY(0) && tty.isTTY(1)
  if (!screen) console.log('\n  Opening…')
  const { home, seeds, keys, apps } = await wait(load(), 'Opening', installed())
  try {
    if (!screen) return await serve(apps, code)
    await open({ apps, keys, code, project: code ? null : here() })
  } finally {
    leave()
    if (process.env.CERO_LEFT) fs.writeSync(3, 'left')
    seeds.close()
    await apps.close()
    await home.close()
  }
}

async function open({ apps, keys, code, project }) {
  const { App } = await lazy('app')
  const { Devices } = await lazy('devices')
  const { Home } = await lazy('home')
  const stage = new Stage()
  const { home } = apps
  const devices = new Devices({ home, keys })
  const menu = new Home({
    stage,
    apps,
    home,
    keys,
    devices,
    computer: COMPUTER,
    version: installed()
  })
  const running = new Map()
  let active = null
  apps.onchange = (session) => {
    if (session && session === active) return stage.send({ type: 'changed' })
    const redraw = () => stage.send({ type: 'redraw' })
    if (!session) return redraw()
    session.sync().then(redraw, redraw)
  }
  for (const signal of SIGNALS) process.on(signal, () => stage.close())
  refresh(stage)
  if (code && devices.owns(code)) {
    await menu.link(code)
    code = null
    project = here()
  }
  await menu.welcome()

  const visit = async (session, project) => {
    await wait(apps.attach(session, project))
    const { room } = session
    if (keys.key && !room.removed && !room.keyed && (session.step === 'key' || session.signer)) {
      await room.addKey(keys.key)
    }
    if (!running.has(session)) {
      running.set(session, new App({ session, keys, notice: menu.takeNotice() }))
    }
    const app = running.get(session)
    active = session
    menu.selected = room.room.id
    try {
      let result = null
      do {
        await stage.show(app, result)
        result = await app.leave()
      } while (result)
    } finally {
      await app.running
      active = null
    }
  }

  const mine = async () => (project ? wait(apps.find(project)) : null)
  let session = code ? await wait(apps.add({ invite: code }), 'Joining') : null
  let folder = null
  apps.follow()
  for (;;) {
    try {
      if (session) await visit(session, folder && here())
      const owned = await mine().catch((err) => void (menu.error = explain(err)))
      menu.selected ||= owned?.room.room.id || 'folder'
      const picked = await menu.choose(owned === null ? project : null)
      if (!picked) return
      session = await wait(picked.id ? apps.open(picked.id) : apps.add({ name: project.name }))
      folder = !picked.id || session === owned
    } catch (err) {
      if (err === QUIT) throw err
      menu.error = explain(err)
      session = null
    }
  }
}

async function serve(apps, code) {
  if (!apps.home.name) await apps.home.setName(COMPUTER)
  if (code) await apps.add({ invite: code })
  if (!apps.list.length) throw new Error('Join a project first: cero join <code>')
  apps.onchange = (session) => session.sync().catch(noop)
  await apps.openAll()
  console.log(`\n  Keeping your projects online`)
  await new Promise((resolve) => {
    for (const signal of ['SIGINT', ...SIGNALS]) process.once(signal, resolve)
  })
}

async function refresh(stage) {
  const { update } = await lazy('update')
  const latest = await update(installed()).catch(() => null)
  if (latest) stage.send({ type: 'notice', text: `Updated to ${latest}. It opens next time.` })
}

function here() {
  return findProject({ dir: cwd, home: dir, pear })
}

function installed() {
  return read(fileURLToPath(new URL('../package.json', import.meta.url))).version
}

// Bare loads a literal import() at start, so the name is put together here.
function lazy(name) {
  return import(`./${name}.js`)
}

function noop() {}
