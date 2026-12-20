import HyperDB from 'hyperdb'
import Hypercore from 'hypercore'
import c from 'compact-encoding'
import safetyCatch from 'safety-catch'
import b4a from 'b4a'
import hid from 'hypercore-id-encoding'

import { ADMIN, RANK } from '../lib/constants.js'
import { hasKey, keyId } from '../lib/keys.js'
import { bounded, awaitEvent } from '../lib/wait.js'
import { CeroError } from '../lib/errors.js'
import { EpochAutobee, loadEpochs } from './encryption.js'

const recovery = []
Hypercore.setRecoveryPeers(recovery)

const KNOWN = 'cero/known'
const keys = c.array(c.fixed32)
const PUSH_RETRY = 5000

export class Replica {
  /** @param {import('./index.js').Database} db */
  constructor(db) {
    this.db = db
    this.store = db.store
    this.network = db.network
    this.bee = null
    for (const key of this.network?.mirrors || []) {
      if (!hasKey(recovery, key)) recovery.push(key)
    }
    this._appliedVer = null
    this._skipped = null
    this._applied = false
    this._landed = false
    /** @type {{ key: Uint8Array, length: number } | null} */
    this._vouched = null
    this._hooked = 0
    this.rebuilding = null
    this.writable = false
    this._discovery = null
    /** @type {Uint8Array[]} */
    this.known = []
    this._saved = ''
    this._meeting = null
    this.pushing = null
    this._pushed = -1
    this._pendingPush = null
    this._onResume = () => {
      const name = this._pendingPush
      this._pendingPush = null
      if (name) this._push(name)
    }
    this._held = new Map()
  }

  async open() {
    await this._onWriter(async (local) => {
      await loadEpochs(this.db.keyring, local)
      const skipped = await local.getUserData('cero/skipped')
      this._skipped = skipped ? c.decode(c.uint, skipped) : null
      if (await local.getUserData('cero/behind')) await local.setUserData('cero/behind', null)
    })
    await this._boot()
    const caught = this._skipped !== null && this._skipped <= this.db.version
    if (caught || (await this._foreign(this.db.view))) {
      await this._boot({ land: false, heads: await this._wipe() })
    }
    await this.db.rotation.hydrate()
    if (this.db._delivered) await this.db.rotation._save()
    this.db._track(await this.db.dispatcher.version(this.db.view))
    await this.db.rotation.pick()
    this.db.on('update', () => this.db.rotation.heal())
    this.db.rotation.heal()
    this.writable = this.bee.writable
    this._wire()
    if (this.network) {
      const stored = await this.bee.local.getUserData(KNOWN)
      if (stored) this.known = c.decode(keys, stored)
      this._saved = signature(this.known)
      this._meet()
    }
  }

  async close() {
    this.network?.off('resume', this._onResume)
    this._meeting?.destroy()
    this._meeting = null
    this._discovery?.destroy().catch(safetyCatch)
    this._discovery = null
    const held = [...this._held.values()]
    this._held.clear()
    for (const { range } of held) range.destroy()
    await Promise.allSettled(held.map(({ core }) => core.close()))
    await this.bee?.close()
    this.bee = null
  }

  async append(wrapped, ops, optimistic) {
    await this.bee.append(wrapped.length === 1 ? wrapped[0] : wrapped, { optimistic })
    if (!this.db.push) return
    for (const [op] of ops) {
      const name = this.db._opInfo.get(`@${this.db.ns}/${op}`)?.push
      if (name) return this._push(name)
    }
  }

  _wire() {
    const { bee } = this
    bee.on('writable', () => this._onwritable())
    bee.on('unwritable', () => {
      this.writable = false
      if (this._meeting) {
        this._meeting.destroy()
        this._meeting = null
        this._keep([])
      }
      this.db.emit('unwritable')
    })
    bee.on('error', this.db._onerror)
    bee.on('warning', this.db._onerror)
    bee.on('move-to', () => this._onmove(bee))
    bee.view.watch(() => {
      const hooked = this._hooked
      Promise.resolve().then(() => {
        if (this._hooked === hooked && this.bee === bee && !this.db.closing) {
          this.db.emit('update', new Set(['*']))
        }
      })
    })
    if (this.network && !this.network.mirrors.length) {
      bee.on('move-to', () => this._holdRoom().catch(safetyCatch))
      this._holdRoom().catch(safetyCatch)
    }
  }

  async _onwritable() {
    const { bee } = this
    try {
      await bee.updated()
    } catch {
      return
    }
    if (bee !== this.bee || this.writable || !bee.writable || this.db.closing) return
    this.writable = true
    if (this.db.opened && this.network && !this._meeting) this._meet()
    this.db.emit('writable')
  }

  async _onWriter(task) {
    const session = this.store.namespace(this.db.namespace)
    try {
      const local = session.get({
        keyPair: this.db.keyPair,
        manifest: {
          version: this.store.manifestVersion,
          signers: [{ publicKey: this.db.keyPair.publicKey }]
        },
        active: false
      })
      await local.ready()
      await task(local)
    } finally {
      await session.close()
    }
  }

  async _boot({ land = true, heads = null } = {}) {
    const { db } = this
    db._dbVersion = null
    this._appliedVer = null
    const session = this.store.namespace(db.namespace)
    try {
      this.bee = new EpochAutobee(session, db.key, {
        keyPair: db.keyPair,
        encryptionKey: db.encryptionKey,
        keyring: db.keyring,
        optimistic: true,
        fastForward: land ? undefined : false,
        wakeup: this.network?.wakeup || undefined,
        open: (b) => HyperDB.bee2(b, db.spec.database, { autoUpdate: true }),
        warmup: (view) => this._landable(view),
        isTrusted: this._isTrusted.bind(this),
        mostRecentTrusted: this._mostRecentTrusted.bind(this),
        apply: this._apply.bind(this),
        update: this._update.bind(this)
      })
    } catch (err) {
      await session.close().catch(safetyCatch)
      throw err
    }
    const { bee } = this
    await bee.ready()
    db.key = bee.key
    db._writerId = keyId(bee.local.key)
    if (this.network) {
      this.network.attach(bee, { priority: db.root ? 2 : undefined })
      this._discovery ??= this.network.join(bee.discoveryKey, { pin: db.pinned })
    }
    await bee.update()
    if (!heads) return
    bee.hintWakeup(heads)
    await bee.update()
  }

  async _isTrusted(writer, view, boundReads = true) {
    try {
      const read = boundReads ? bounded : (promise) => promise.then((value) => ({ value }))
      const row = await read(view.get(`@${this.db.ns}/devices`, { id: keyId(writer) }))
      if (!row) return false
      if (row.value) {
        const member = await read(view.get(`@${this.db.ns}/members`, { id: row.value.memberId }))
        return RANK[member?.value?.role] >= RANK[ADMIN]
      }
      const firstDevice = await read(view.find(`@${this.db.ns}/devices`, { limit: 1 }).toArray())
      return (
        !!firstDevice &&
        firstDevice.value.length === 0 &&
        !!this.db.key &&
        b4a.equals(writer, this.db.key)
      )
    } catch {
      return false
    }
  }

  async _mostRecentTrusted(target, reference) {
    if (reference || target === this.db.view) return null
    return (await this._isTrusted(this.db.writerKey, target)) ? null : this._vouched
  }

  async _vouch(nodes, view) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const { key, length } = nodes[i]
      if (i < nodes.length - 1 && b4a.equals(key, nodes[i + 1].key)) continue
      if (!(await this._isTrusted(key, view, false))) continue
      this._vouched = { key, length }
      return
    }
  }

  build() {
    const { spec, rules, version } = this.db
    return [spec.database.versions.db, rules, version, this._skipped ?? 0]
  }

  async _foreign(view) {
    const built = await this.db.dispatcher.built(view)
    const own = this.build()
    return built !== null && built.some((n, i) => n !== own[i])
  }

  // Accepting a view built under different rules forces another replay at every open.
  async _landable(view) {
    if (await this._foreign(view)) throw CeroError.REFUSED('build', 'a view another build applied')
    return this.db.dispatcher.version(view)
  }

  _onmove(bee = this.bee) {
    const prev = this.rebuilding
    const next = (async () => {
      await prev
      if (bee === this.bee && !this.db.closing && (await this._foreign(bee.view))) {
        await this._rebuild()
      }
    })()
      .catch(this.db._onerror)
      .finally(() => {
        if (this.rebuilding === next) this.rebuilding = null
      })
    this.rebuilding = next
  }

  async _rebuild() {
    await Promise.allSettled(this.db._writes)
    const heads = await this._wipe()
    if (this.db.closing) return
    await this._boot({ land: false, heads })
    this._wire()
  }

  async _wipe() {
    const heads = []
    for await (const { key, length } of this.bee.system.list()) heads.push({ key, length })
    await this.bee.close()
    await this._onWriter(async (writer) => {
      await writer.setUserData('autobee/head', null)
      await writer.setUserData('cero/skipped', null)
    })
    this._skipped = null
    this.db._dbVersion = null
    return heads
  }

  skip(version) {
    if (this._skipped !== null && version >= this._skipped) return
    this._skipped = version
    this.bee.local.setUserData('cero/skipped', c.encode(c.uint, version)).catch(this.db._onerror)
  }

  async _apply(nodes, view, host) {
    this._applied = true
    const { landed, ops, changed, vouched, version } = await this.db.dispatcher.apply(
      nodes,
      view,
      host
    )
    this._appliedVer = version
    await this.db.rotation.pick(view)
    if (vouched) this._vouched = vouched
    else await this._vouch(nodes, view)
    if (landed.length > 0) this._landed = true
    this.db._notify(landed, changed, ops)
  }

  async _update(db) {
    this._hooked++
    await db.update()
    const version =
      this._applied && this._appliedVer != null
        ? this._appliedVer
        : await this.db.dispatcher.version(db)
    this.db._track(version)
    const touched = this.db._touched
    const quiet = this._applied && touched.size === 0
    const landed = this._landed
    this.db._touched = new Set()
    this._applied = false
    this._appliedVer = null
    this._landed = false
    if (!quiet) this.db.emit('update', touched.size === 0 ? new Set(['*']) : touched)
    if (!quiet || landed) this._discovery?.touch()
  }

  _meet() {
    const { key, discoveryKey } = this.bee.wakeupCapability
    const add = (peers) => {
      let known = this.known
      for (const { stream } of peers) {
        const remoteKey = stream.remotePublicKey
        if (!this.network.replicator?.hasConnection(remoteKey)) continue
        if (hasKey(this.network.mirrors, remoteKey)) continue
        known = [remoteKey, ...known.filter((k) => !b4a.equals(k, remoteKey))]
      }
      this._keep(known.slice(0, this.network.presence.known))
    }
    this._meeting = this.network.wakeup.session(key, {
      discoveryKey,
      active: false,
      onpeeradd: (peer) => add([peer])
    })
    add(this._meeting.peers)
  }

  _keep(known) {
    this.known = known
    this._discovery?.know(known)
    const saved = signature(known)
    if (saved === this._saved || this.db.closing || !this.bee) return
    this._saved = saved
    const { bee } = this
    ;(async () => {
      await bee.ready()
      await bee.local.setUserData(KNOWN, known.length ? c.encode(keys, known) : null)
    })().catch((err) => {
      this._saved = null
      if (bee === this.bee && !this.db.closing) this.db._onerror(err)
    })
  }

  async _holdRoom() {
    const { bee } = this
    const { views } = await bee.cores({ all: true })
    if (bee !== this.bee) return
    for (const key of views) this._hold(key)
    for await (const writer of bee.system.list()) {
      if (bee !== this.bee) return
      this._hold(writer.key, writer.length)
    }
  }

  _hold(key, end = -1) {
    const id = b4a.toHex(key)
    const held = this._held.get(id)
    if (this.db.closing || (held && (held.end === -1 || end <= held.end))) return
    const other = end !== -1 && !b4a.equals(key, this.bee.local.key)
    const group = other ? this.bee.wakeupCapability?.discoveryKey || null : null
    const core = held ? held.core : this.store.get({ key, active: false, group })
    held?.range.destroy()
    this._held.set(id, { core, end, range: core.download({ start: 0, end }) })
  }

  _push(name) {
    if (!this.network?.mirrors.length || this.db.closing) return
    if (this.pushing || this.network.suspended) {
      if (!this.pushing && !this._pendingPush) this.network.once('resume', this._onResume)
      this._pendingPush = name
      return
    }
    this.pushing = this._send(name).finally(() => {
      this.pushing = null
      this._onResume()
    })
  }

  async _send(name) {
    for (let tries = 0; ; tries++) {
      if (this.db.closing || !this.bee) return
      if (this.network.suspended) {
        this._pendingPush ??= name
        return
      }
      const core = this.bee.local
      const index = core.length - 1
      if (index === this._pushed) return
      try {
        await this.network.peering().sendNotification(core, this.network.mirrorsFor(this.db.key), {
          roomKey: this.db.key,
          index,
          extra: b4a.from(this._pendingPush ?? name)
        })
        this._pushed = index
        return
      } catch (err) {
        safetyCatch(err)
        if (tries) return
        await new Promise((resolve) => setTimeout(resolve, PUSH_RETRY).unref())
      }
    }
  }

  setActive(active) {
    if (active) this._discovery?.touch()
    else this._discovery?.release()
  }

  async waitHeld({ applied = false, except = [], timeout = 0 } = {}) {
    this.db.guard()
    const late = { timeout, coalesce: applied, onTimeout: () => false }
    const core = this.bee.local
    const { length } = core
    if (applied && length === 0) return true
    if (applied) {
      return awaitEvent(
        this.db,
        ['update'],
        async () => {
          if (this.db.closing || this.db.closed) throw CeroError.CLOSED('Database')
          return (await this._heard(except, length)) ? true : undefined
        },
        late
      )
    }
    if (core.remoteContiguousLength >= length) return true
    return awaitEvent(
      core,
      ['remote-contiguous-length'],
      () => {
        if (this.db.closing || core.closed) throw CeroError.CLOSED('Database')
        return core.remoteContiguousLength >= length ? true : undefined
      },
      late
    )
  }

  async _heard(removed, length) {
    const { local } = this.bee
    const floor = (await this.bee.readOplog(local, length)).op.timestamp
    const stack = []
    for (const row of (await this.db.get('devices')).data) {
      if (row.id === this.db._writerId || !row.key || hasKey(removed, row.key)) {
        continue
      }
      const key = hid.decode(row.id)
      const info = await this.bee.system.get(key)
      if (info) stack.push({ key, length: info.length })
    }
    const cores = new Map()
    const seen = new Set()
    try {
      while (stack.length) {
        const link = stack.pop()
        if (b4a.equals(link.key, local.key)) {
          if (link.length >= length) return true
          continue
        }
        const hex = b4a.toHex(link.key)
        const nodeId = `${hex}/${link.length}`
        if (link.length === 0 || seen.has(nodeId)) continue
        seen.add(nodeId)
        let core = cores.get(hex)
        if (!core) {
          core = this.bee.openCore(link.key)
          cores.set(hex, core)
        }
        await core.ready()
        if (!(await core.has(link.length - 1))) continue
        const { op } = await this.bee.readOplog(core, link.length)
        if (op.timestamp < floor) continue
        stack.push(...op.links, { key: link.key, length: link.length - 1 })
        if (op.witness) stack.push(op.witness.link)
      }
      return false
    } finally {
      for (const core of cores.values()) await core.close()
    }
  }
}

function signature(known) {
  return known
    .map((key) => b4a.toHex(key))
    .sort()
    .join()
}
