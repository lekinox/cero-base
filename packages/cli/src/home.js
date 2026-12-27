import { explain } from './errors.js'
import { wait } from './screen.js'

const JOIN = 'Join a project'
const LOST = 'It cannot be recovered'
const BACKUP = 'Keep a copy of ~/.pear. Without it you cannot sign'

export class Home {
  constructor({ stage, apps, home, keys, computer, version }) {
    this.stage = stage
    this.apps = apps
    this.home = home
    this.keys = keys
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
      { id: 'password', text: 'Password', detail: password }
    ]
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
      try {
        return await wait(this.apps.add({ invite: invite.split(/\s+/).pop() }), 'Joining')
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
