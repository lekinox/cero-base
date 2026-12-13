import b4a from 'b4a'
import ReadyResource from 'ready-resource'
import AbortController from 'bare-abort-controller'
import { Database, CeroError } from '@cero-base/core'
import { subscribe } from '@cero-base/core/utils'
import { STATUS } from '../lib/constants.js'
import { refs } from '../lib/device.js'
import { Files } from '../lib/files.js'
import { Topics } from '../push/topics.js'
import { Nearby } from '../lib/nearby.js'
import { get } from '../operators/crud.js'

const RESOURCES = ['device', 'identity', 'database', 'pair', 'shared', 'entry']

class Context extends ReadyResource {
  constructor(id, resources = {}, { ontrace, onerror = () => {} } = {}) {
    super()
    this.id = id
    const logs = (resources.device ?? resources.entry?.me?.device)?.logs
    this.onerror = logs?.onerror ?? onerror
    this.suspended = false
    this._resources = {}
    this._owned = new Set()
    this.trace = (what, fields) => {
      logs?.trace(what, fields)
      ontrace?.({ what, context: this.id, ...fields })
    }
    this._hold(resources)
  }

  _hold(resources) {
    for (const [name, resource] of Object.entries(resources)) {
      if (!RESOURCES.includes(name)) throw CeroError.INVALID('not a resource: ' + name)
      if (resource != null) this._resources[name] = resource
    }
    if (!resources.database) return
    const { entry } = this._resources
    const root = entry?.me === this
    for (const [name, ref] of Object.entries(refs(this, resources.database))) {
      const taken = RESOURCES.includes(name) ? name in this._resources : name in this
      if (taken) throw CeroError.INVALID('table name taken: ' + name)
      if (entry && name === 'status') ref.store = status(this)
      if (entry && name === 'files') this._stopWith((ref.store = new Files(this)))
      if (root && name === 'topics') ref.store = new Topics(this)
      if (root && name === 'logs') ref.store = this.device.logs
      if (root && name === 'nearby') ref.store = new Nearby(this)
      Object.defineProperty(this, name, { value: ref })
    }
  }

  get _held() {
    return RESOURCES.map((name) => this._resources[name]).filter(Boolean)
  }

  _database({ storage, network }, { writer: keyPair, ...opts }) {
    const { identity, onerror } = this
    return new Database({ store: storage.store, identity, network, keyPair, onerror, ...opts })
  }

  over(database) {
    const { identity } = this._resources
    const batch = new Context(this.id, { identity, database }, { onerror: this.onerror })
    const files = this.files?.store.over?.(database)
    if (files) batch.files.store = files
    return batch
  }

  async _open() {
    const opened = []
    try {
      await this._make?.()
      this._begin?.()
      for (const held of this._held) {
        await held.ready?.()
        if (held.closing && !held.opened) throw CeroError.CLOSED('context')
        opened.push(held)
      }
      await this._ready?.()
    } catch (err) {
      const begun = this._held.filter((held) => opened.includes(held) || held.opened)
      const failed = await settle('close', [...begun, ...this._owned].toReversed())
      failed.forEach(this.onerror)
      throw err
    }
    this.trace('open')
  }

  suspend() {
    return this._turn('suspend', true)
  }

  resume() {
    return this._turn('resume', false)
  }

  _turn(moment, suspended) {
    this._asked = suspended
    const turn = async () => {
      const moot = () => this.suspended === suspended || this._asked !== suspended
      if (moot()) return
      if (suspended) await this._handoff?.()
      if (moot()) return
      this.suspended = suspended
      await this._reach(moment)
      this.emit(moment)
    }
    this._turning = Promise.resolve(this._turning).then(turn, turn)
    return this._turning
  }

  async _close() {
    await null
    return this._reach('close')
  }

  own(resource) {
    const part = { close: () => resource.destroy?.(), holders: !this._arriving }
    if (this.closing) part.close()
    else this._owned.add(part)
    resource.once?.('close', () => this._owned.delete(part))
    return resource
  }

  _disown() {
    for (const part of [...this._owned]) if (part.holders) part.close()
  }

  get signal() {
    if (!this._aborter) {
      this._aborter = new AbortController()
      if (this.closing) this._aborter.abort()
      else this._stopWith(() => this._aborter.abort())
    }
    return this._aborter.signal
  }

  _stopWith(part) {
    if (typeof part === 'function') part = { close: part }
    if (!part || part === this || typeof part.close !== 'function') return
    if (this.closing) return part.close()
    this._owned.add(part)
  }

  async _install(extensions, method) {
    const starts = extensions.map(async (ext) => this._stopWith(await ext[method]?.(this)))
    return (await Promise.allSettled(starts)).find((result) => result.status === 'rejected')
  }

  async _extend(extensions) {
    this._arriving = true
    const failed = await this._install(extensions, 'open')
    this._arriving = false
    if (failed) {
      await this.close({ all: true }).catch(this.onerror)
      throw failed.reason
    }
    if (this.closing) throw CeroError.CLOSED('shared context')
    return this
  }

  async _reach(moment) {
    const parts = [...this._held, ...this._owned]
    const [failed, ...more] = await settle(moment, moment === 'resume' ? parts : parts.toReversed())
    more.forEach(this.onerror)
    if (failed) throw failed
    this.trace(moment)
  }
}

for (const name of RESOURCES) {
  Object.defineProperty(Context.prototype, name, {
    get() {
      if (name in this._resources) return this._resources[name]
      throw CeroError.INVALID('no ' + name)
    }
  })
}

function status(ctx) {
  const read = async () => {
    const { database, entry } = ctx
    const [status, member] = await Promise.all([
      database.getStatus(),
      get(ctx.members, ctx.identity.id)
    ])
    const { me } = entry
    const nearby = STATUS[me.device.bluetooth?.state.toUpperCase()] ?? null
    const data = { ...status, role: member.data?.role ?? null, suspended: me.suspended, nearby }
    if (ctx !== me) data.topic = b4a.toHex(database.discoveryKey)
    return { data }
  }
  const watch = () => subscribe({ get: read, watch: (fn) => heard(ctx, fn) })
  return { refs: { status: { kind: 'single' } }, get: read, watch }
}

function heard(ctx, fn) {
  const { me } = ctx.entry
  const sources = [
    ...['update', 'writable', 'unwritable', 'behind'].map((event) => [ctx.database, event]),
    ...(ctx === me ? [] : [[me.database, 'behind']]),
    ...['suspend', 'resume'].map((event) => [ctx.entry.me, event]),
    [ctx.entry.me.device, 'nearby']
  ]
  for (const [emitter, event] of sources) emitter.on(event, fn)
  return () => sources.forEach(([emitter, event]) => emitter.off(event, fn))
}

async function settle(moment, parts) {
  const failed = []
  for (const part of parts) {
    try {
      await part[moment]?.()
    } catch (err) {
      failed.push(err)
    }
  }
  return failed
}

export { Context }
