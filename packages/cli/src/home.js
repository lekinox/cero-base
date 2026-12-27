import { Adding, short } from './adding.js'
import { explain } from './errors.js'
import { wait } from './screen.js'

const JOIN = 'Join a project'
const LOST = 'It cannot be recovered'
const BACKUP = 'Keep a copy of ~/.pear. Without it you cannot sign'

export class Home {
  constructor({ stage, apps, home, keys, devices, computer, version }) {
    this.stage = stage
    this.apps = apps
    this.home = home
    this.keys = keys
    this.devices = devices
    this.count = 1
    this.computer = computer
    this.version = version
    this.error = ''
    this.notice = ''
    this.selected = null
  }

  async welcome() {
    const fresh = !this.home.name || !this.apps.list.length
    if (!this.home.name) await this.rename('esc skip')
    if (!this.home.name) await this.home.setName(this.computer)
    if (fresh && !this.keys.key) {
      await this.password(`Hi ${this.home.name}. Choose a password to sign with`, 'esc skip')
    }
  }

  async choose(project) {
    for (;;) {
      this.count = (await this.devices.list()).length
      const rows = this.rows(project)
      const { error } = this
      const alone = !this.apps.list.length && !project
      const note =
        this.takeNotice() || (alone && 'To release your own project, open cero in its folder')
      this.error = ''
      const at = await this.stage.ask({
        title: this.version,
        items: () => this.rows(project),
        at: Math.max(
          0,
          rows.findIndex(({ id }) => id === this.selected)
        ),
        error,
        note,
        hint: 'enter select · ↑↓ move · esc quit'
      })
      if (at === null) return null
      const { id } = rows[at]
      this.selected = id
      if (id === 'name') await this.rename('esc back')
      else if (id === 'password') await this.secure()
      else if (id === 'devices') await this.manage()
      else if (id === 'join') {
        const session = await this.join()
        if (session) return { id: session.room.room.id }
      } else if (id !== 'folder') return { id }
      else if (await this.agrees(project)) return { project }
    }
  }

  secure() {
    return this.keys.key ? this.change() : this.password('Choose a password', 'esc back')
  }

  takeNotice() {
    const { notice } = this
    this.notice = ''
    return notice
  }

  rows(project) {
    const rows = this.apps.list.map(({ id, name }) => {
      const session = this.apps.sessions.get(id)
      const { text, mine, pending } = session?.status || {}
      return {
        id,
        text: session?.title || name || 'New project',
        detail: mine || pending ? text : '',
        mine
      }
    })
    if (project) {
      const text = `${project.multisig ? 'Take over' : 'Set up'} ${project.name}`
      rows.push({ id: 'folder', text, detail: 'this folder', mine: true })
    }
    rows.push({ id: 'join', text: JOIN })
    rows[0].heading = 'Projects'
    const password = this.keys.key ? 'change' : 'create'
    return [
      ...rows,
      { id: 'name', text: 'Name', detail: this.home.name, heading: 'Settings' },
      { id: 'password', text: 'Password', detail: password },
      { id: 'devices', text: 'Devices', detail: String(this.count) }
    ]
  }

  async manage() {
    let error = ''
    for (;;) {
      const list = await this.devices.list()
      const at = await this.stage.ask({
        title: 'Devices',
        items: [
          ...list.map(({ name, here }) => ({ text: name, detail: here ? 'this one' : 'remove' })),
          { text: 'Add a device' }
        ],
        at: list.length,
        error,
        note: this.takeNotice(),
        hint: 'enter select · ↑↓ move · esc back'
      })
      if (at === null) return
      error = ''
      try {
        if (at === list.length) await this.add()
        else if (!list[at].here) await this.removes(list[at])
      } catch (err) {
        error = explain(err)
      }
    }
  }

  async add() {
    const adding = new Adding({ code: await this.devices.invite() })
    const stop = this.devices.requests((request) => this.stage.send({ type: 'request', request }))
    try {
      await this.stage.show(adding)
    } finally {
      stop()
    }
    const { request, answer } = adding
    if (!request) return
    if (!answer) return this.devices.decline(request)
    await wait(this.devices.accept(request), 'Adding your device')
    this.notice = 'Your device was added'
  }

  async removes({ id, name }) {
    const sure = await this.stage.ask({
      title: 'Devices',
      text: `Are you sure you want to remove ${name}?`,
      hint: 'enter yes · esc no'
    })
    if (!sure) return
    await wait(this.devices.remove(id), 'Removing')
    this.notice = `${name} was removed. If you lost it, change your signing key too`
  }

  async link(code) {
    if (this.apps.list.length) throw new Error('This device already has projects of its own')
    const sure = await this.stage.ask({
      title: 'Add this device',
      text: 'Are you sure this code is from your own device?',
      note: 'This one will be the same person as the one that made it',
      hint: 'enter yes · esc no'
    })
    if (!sure) return
    const waiting = (say) =>
      this.devices.link(code, (id) =>
        say(`Your other device should show ${short(id)}. Say yes there`)
      )
    try {
      await wait(waiting, 'Looking for your other device')
      this.notice = `You are ${this.home.name} on this device too`
    } finally {
      await this.apps.refresh()
      this.apps.follow()
    }
  }

  async agrees(project) {
    if (!project.multisig) return true
    return this.stage.ask({
      title: project.name,
      text: 'Take over releases here?',
      note: 'Only if the other computer is gone',
      hint: 'enter yes · esc no'
    })
  }

  async join() {
    let error = ''
    for (;;) {
      const invite = await this.stage.ask({
        title: JOIN,
        text: 'Paste the invite',
        write: true,
        error,
        hint: 'enter join · esc back'
      })
      if (!invite) return null
      const code = invite.trim().split(/\s+/).pop()
      try {
        if (this.devices.owns(code)) return void (await this.link(code))
        return await wait(this.apps.add({ invite: code }), 'Joining')
      } catch (err) {
        error = explain(err)
      }
    }
  }

  async rename(back) {
    const value = this.home.name || this.computer
    const name = await this.stage.ask({ text: 'Your name', value, hint: `enter ok · ${back}` })
    if (name) await this.home.setName(name)
  }

  async change() {
    let error = ''
    for (;;) {
      const before = await this.secret({ text: 'Old password', error })
      if (!before) return
      try {
        await wait(this.keys.check(before), 'Checking')
      } catch (err) {
        error = explain(err)
        continue
      }
      const after = await this.twice({ text: 'New password', note: LOST })
      if (!after) return
      await wait(this.keys.change(before, after), 'Changing your password')
      this.notice = 'Password changed. Keep a new copy of ~/.pear'
      return
    }
  }

  async password(text, back) {
    const password = await this.twice({ text, note: LOST, hint: `enter ok · ${back}` })
    if (!password) return
    await wait(this.keys.create(password), 'Making your key')
    this.notice = BACKUP
  }

  async twice(question) {
    let error = ''
    for (;;) {
      const first = await this.secret({ ...question, error })
      if (!first) return null
      const again = await this.secret({ text: 'Type it again' })
      if (again === first) return first
      error = again ? 'They are not the same' : ''
    }
  }

  secret(question) {
    return this.stage.ask({ secret: true, hint: 'enter ok · esc back', ...question })
  }
}
