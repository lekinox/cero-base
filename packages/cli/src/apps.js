import path from 'bare-path'

import { read, write } from './files.js'
import { pear } from './pear.js'
import { findProject } from './project.js'
import { Room } from './room.js'
import { Session } from './session.js'

export class Apps {
  constructor({ dir, home, keys, seeds, onchange = noop }) {
    this.dir = dir
    this.home = home
    this.keys = keys
    this.seeds = seeds
    this.onchange = onchange
    this.file = path.join(dir, 'folders.json')
    this.folders = {}
    this.list = []
    this.stream = null
    this.opening = new Map()
    this.sessions = new Map()
  }

  async refresh() {
    this.list = await this.home.list()
    this.folders = read(this.file) || {}
  }

  follow() {
    this.stream?.destroy()
    this.stream = this.home.projects(() => this.update().catch(noop))
  }

  async update() {
    await this.refresh()
    this.onchange(null)
    await this.openAll()
  }

  open(id) {
    if (!this.opening.has(id)) {
      const opened = this.enter({ id }).catch((err) => {
        this.opening.delete(id)
        throw err
      })
      this.opening.set(id, opened)
    }
    return this.opening.get(id)
  }

  async openAll() {
    const opened = await Promise.allSettled(this.list.map(({ id }) => this.open(id)))
    const failed = opened.find(({ status }) => status === 'rejected')
    if (failed && !this.sessions.size) throw failed.reason
  }

  async add(target) {
    const session = await this.enter(target)
    this.opening.set(session.room.room.id, Promise.resolve(session))
    await this.refresh()
    return session
  }

  async enter(target) {
    const room = new Room({ dir: this.dir, me: this.home.me })
    await room.enter(target)
    const { id } = room.room
    if (this.sessions.has(id)) {
      await room.close()
      return this.sessions.get(id)
    }
    const { dir, keys, seeds } = this
    const session = new Session({ room, pear, keys, seeds, dir })
    this.sessions.set(id, session)
    room.onchange = () => this.onchange(session)
    try {
      await session.ready()
      session.loading?.then(() => this.onchange(null))
    } catch (err) {
      this.sessions.delete(id)
      await room.close()
      throw err
    }
    return session
  }

  async find(project) {
    for (const { id, name } of this.list) {
      if (name !== project.name) continue
      const session = await this.open(id)
      if (session.room.owner) return session
    }
    return null
  }

  async attach(session, project) {
    const { id } = session.room.room
    const folders = read(this.file) || {}
    if (!project && session.room.owner && folders[id]) {
      const { name } = this.list.find((app) => app.id === id)
      project = findProject({ dir: folders[id], home: this.dir, pear })
      if (project?.name !== name) project = null
    }
    if (!project) return
    await session.attach(project)
    this.folders = { ...folders, [id]: project.dir }
    write(this.file, this.folders)
  }

  async close() {
    this.stream?.destroy()
    await Promise.all([...this.sessions.values()].map(({ room }) => room.close()))
  }
}

function noop() {}
