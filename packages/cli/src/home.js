import { explain } from './errors.js'
import { wait } from './screen.js'

const JOIN = { text: 'Join an app' }
const SETTINGS = { text: 'Settings' }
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
      const answers = this.apps.list.map(({ id }) => ({ id }))
      if (project) answers.push({ project })
      const bare = !answers.length
      const { error } = this
      const note = this.takeNotice() || (bare && 'To release your own app, open cero in its folder')
      this.error = ''
      const at = await this.stage.ask({
        items: () => this.rows(project),
        error,
        note,
        hint: 'enter open · esc quit'
      })
      if (at === null) return null
      const answer = answers[at]
      if (answer?.id) return answer
      if (answer && (await this.agrees(project))) return answer
      if (at === answers.length) {
        const session = await this.join()
        if (session) return { id: session.room.room.id }
      }
      if (at === answers.length + 1) await this.settings()
    }
  }

  takeNotice() {
    const { notice } = this
    this.notice = ''
    return notice
  }

  rows(project) {
    const rows = this.apps.list.map(({ id, name }) => {
      const session = this.apps.sessions.get(id)
      const { text, mine } = session?.status || { text: '…' }
      return {
        text: session?.title || name || 'New app',
        detail: text,
        mine,
        dir: this.apps.folders[id]
      }
    })
    if (project) {
      const text = `${project.multisig ? 'Take over' : 'Set up'} ${project.name}`
      rows.push({ text, detail: 'this folder', mine: true, dir: project.dir })
    }
    if (rows.length) return [...rows, JOIN, SETTINGS]
    return [
      { ...JOIN, detail: 'paste an invite' },
      { ...SETTINGS, detail: 'name, password' }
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
        title: JOIN.text,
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

  async settings() {
    for (;;) {
      const { key } = this.keys
      const at = await this.stage.ask({
        title: SETTINGS.text,
        items: [
          { text: 'Name', detail: this.home.name },
          { text: 'Password', detail: key ? 'change' : 'create' },
          { text: 'Version', detail: this.version }
        ],
        note: this.takeNotice(),
        hint: 'enter change · esc back'
      })
      if (at === null) return
      if (at === 0) await this.rename('esc back')
      if (at === 1) await (key ? this.change() : this.password('Choose a password', 'esc back'))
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
