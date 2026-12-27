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
import { QUIT, Stage, wait } from './screen.js'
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
  const { Room } = await import('./room.js')
  const home = new Room({ dir })
  try {
    await wait(home.ready())
    const value = home.name || COMPUTER
    name ||= await new Stage().ask({ text: 'Your name', value, hint: 'enter ok · esc quit' })
    if (!name) return
    await home.setName(name)
    console.log(`\n  You are ${home.name}\n`)
  } finally {
    await home.close()
  }
}

async function start({ code } = {}) {
  const checked = checkVersion()
  const { Apps } = await import('./apps.js')
  const { Keys } = await import('./keys.js')
  const { Room } = await import('./room.js')
  const { Seeds } = await import('./seeds.js')
  const home = new Room({ dir })
  const seeds = new Seeds(follow)
  const keys = new Keys()
  const apps = new Apps({ dir, home, keys, seeds })
  const screen = tty.isTTY(0) && tty.isTTY(1)
  try {
    if (!screen) console.log('\n  Opening…')
    await wait(Promise.all([checked, home.ready()]))
    await apps.refresh()
    if (!screen) return await serve(apps, code)
    await open({ apps, keys, code, project: code ? null : here() })
  } finally {
    seeds.close()
    await apps.close()
    await home.close()
  }
}

async function open({ apps, keys, code, project }) {
  const { App } = await import('./app.js')
  const { Home } = await import('./home.js')
  const stage = new Stage()
  const { home } = apps
  const menu = new Home({ stage, apps, home, keys, computer: COMPUTER, version: installed() })
  const running = new Map()
  let active = null
  apps.onchange = (session) => {
    if (session === active) return stage.send({ type: 'changed' })
    const redraw = () => stage.send({ type: 'redraw' })
    session.sync().then(redraw, redraw)
  }
  for (const signal of SIGNALS) process.on(signal, () => stage.close())
  refresh(stage)
  await menu.welcome()

  const visit = async (session, project) => {
    await wait(apps.attach(session, project))
    const { room } = session
    if (
      keys.key &&
      !room.removed &&
      !room.has(keys.key) &&
      (session.step === 'key' || session.signer)
    ) {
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
  apps.openAll().catch(noop)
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
  const { update } = await import('./update.js')
  const latest = await update(installed()).catch(() => null)
  if (latest) stage.send({ type: 'notice', text: `Updated to ${latest}. It opens next time.` })
}

function here() {
  return findProject({ dir: cwd, home: dir, pear })
}

function installed() {
  return read(fileURLToPath(new URL('../package.json', import.meta.url))).version
}

function noop() {}
