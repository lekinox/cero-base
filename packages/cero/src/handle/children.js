import c from 'compact-encoding'
import safetyCatch from 'safety-catch'
import { Identity } from '@cero-base/core/identity'
import { epochEntries } from '@cero-base/core/database/encryption'
import hid from 'hypercore-id-encoding'
import { admission, onAbort } from '@cero-base/core/utils'
import { CeroError } from '@cero-base/core/errors'
import { NS, PASSES, TIMEOUT } from '../lib/constants.js'
import { pickHandle } from './join.js'

export const children = {
  /**
   * Create a new child handle of `type`. Owner-flow — generates a fresh writer, adds it as a
   * writer + member, and registers the child on the parent's `handles` collection.
   *
   * @param {string} type
   * @param {CreateChildOpts} [opts]
   * @returns {Promise<Handle>}
   * @private
   */
  async _create(type, { name = null } = {}) {
    const writer = Identity.randomKeyPair()
    const child = /** @type {Child} */ (
      this._room({
        spec: pickHandle(this.spec, type),
        namespace: `${NS}/handle/${type}/${writer.id}`,
        keyPair: writer,
        // inheriting identity.encryptionKey would let any member decrypt every handle
        encryptionKey: Identity.randomBytes(32)
      })
    )
    // a failure after the child opens leaks its Database, swarm session and bee
    let publish = null
    let abort = null
    let inflightId = null
    try {
      await child.ready()
      child.name = name

      const id = hid.encode(child.store.key)
      // add-handle makes the row visible before create finishes; a second Handle on the same core deadlocks
      const inflight = new Promise((resolve, reject) => {
        publish = resolve
        abort = reject
      })
      inflight.catch(safetyCatch)
      inflightId = id
      this._loading?.set(id, inflight)
      await this._saveKeyPair(id, writer)

      const ts = Date.now()
      const writerKey = child.store.writerKey
      const { meta, ns, target } = child.store
      const lists =
        (meta.since?.routes[`@${ns}/revoke`] ?? 0) <= target ? await this._lists() : null
      // its key goes in a root row the removed device reads until the root rotates
      const owed = lists && !(await this.store.rotated())
      // one batch, so a handle's first ops land together
      await child.store.tx(async (tx) => {
        // first, so the rest is written at the version
        await tx.call('upgrade', { version: child.store.target })
        await tx.call('add-writer', {
          master: this.identity.publicKey,
          writer: writerKey,
          proof: this.identity.sign(admission(child.store.key, writerKey, child.store.writerKey)),
          ts
        })
        await tx.call('add-member', {
          id: this.identity.id,
          key: writerKey,
          role: 'owner',
          name: null,
          createdAt: ts,
          updatedAt: ts
        })
        // the removals the root holds are in the room from its start: told later, they would rotate it
        if (lists && !owed) {
          await tx.call('revoke', { removed: lists.removed, standing: lists.standing })
        }
      })
      if (owed) {
        await child.store.call('revoke', { removed: lists.removed, standing: lists.standing })
      }
      await this.store.call('add-handle', {
        id,
        type,
        key: child.store.key,
        encryptionKey: child.store.encryptionKey,
        name,
        createdAt: ts,
        updatedAt: ts
      })

      this._adopt(child, { name })
      publish(child)
      this._loading?.delete(id)
      return child
    } catch (err) {
      // a creation the parent's close broke fails with CLOSED, whichever resource went first
      const reason = this.closing || this.closed ? CeroError.CLOSED('Handle') : err
      if (abort) abort(reason)
      if (inflightId) this._loading?.delete(inflightId)
      await child._end().catch(safetyCatch)
      throw reason
    }
  },

  /**
   * Get an open child by id, or re-open it. Concurrent calls for the same id share one
   * in-flight load, so the child is built — and `handle` emitted — exactly once.
   *
   * @param {string} type
   * @param {string} id
   * @returns {Promise<Handle>}
   * @private
   */
  async _load(type, id) {
    const loading = this._loading.get(id)
    // no await unless one is loading: a concurrent open must see this one's entry, not race it
    const open = [...this.children].find((c) => c.id === id) || (loading && (await loading))
    if (open && open.type !== type) {
      throw CeroError.INVALID(`handle ${id} is type ${open.type}, not ${type}`)
    }
    if (open) {
      open._hold()
      return open
    }
    const reopening = this._reopen(type, id)
    this._loading.set(id, reopening)
    try {
      return await reopening
    } finally {
      this._loading.delete(id)
    }
  },

  /**
   * Reconstruct a child handle by id. Reuses the stored writer keypair if available; otherwise
   * stores a fresh one, and a device that may write claims its seat with it.
   *
   * @param {string} type
   * @param {string} id
   * @returns {Promise<Handle>}
   * @private
   */
  async _reopen(type, id) {
    let child = null
    try {
      const { data } = await this.store.get('handles', id)
      // a join with no keys yet is no room to open
      if (!data?.encryptionKey) throw CeroError.UNKNOWN('handle', id)
      if (data.type !== type) {
        throw CeroError.INVALID(`handle ${id} is type ${data.type}, not ${type}`)
      }
      await this._tellings.get(id)
      // stored before its claim is on the log: a retry claims with it, never with another
      const writer = (await this._loadKeyPair(id)) || Identity.randomKeyPair()
      await this._saveKeyPair(id, writer)
      child = this._room({
        spec: pickHandle(this.spec, type),
        namespace: `${NS}/handle/${type}/${id}`,
        key: data.key,
        encryptionKey: data.encryptionKey,
        epochs: data.epochs ? c.decode(epochEntries, data.epochs) : undefined,
        keyPair: /** @type {KeyPair} */ (writer)
      })
      await child.ready()
      // a writer that never wrote has not claimed yet. What was promised to the device that joined is
      // that device's: this one's view may hold the promise and not yet the claim that kept it
      if (!child.store.writable && child.store.length === 0) {
        await child.store.claim({ timeout: TIMEOUT, own: true })
      }
      this._adopt(child, {})
      return child
    } catch (err) {
      await child?._end().catch(safetyCatch)
      // a reopen the root's close broke fails with CLOSED, whichever store went first
      throw this.closing || this.closed ? CeroError.CLOSED('Handle') : err
    }
  },

  /** @private */
  _adopt(child, info) {
    // a closing parent has already closed its children, it would never close this one
    if (this.closing || this.closed) throw CeroError.CLOSED('Handle')
    this._pending.delete(child)
    this.children.add(child)
    child._refs = 1
    this._serve(child)
    this._carry(child)
    // it tells a handle nothing before it has a seat there
    const prune = () => this._prune(child).catch(this._onerror)
    child.store.on('writable', prune)
    child._onclose(() => child.store.off('writable', prune))
    prune()
    this._seats(child)
    const looks = { turn: 0, rooms: new Map() }
    this._looks.set(child, looks)
    const take = () => this._passes(child).catch((err) => this.closing || this._onerror(err))
    child._onclose(child.store.onUpdate(PASSES, take))
    child._onclose(() => {
      this._looks.delete(child)
      for (const look of looks.rooms.values()) look.stop.abort()
    })
    take()
    // what a listener ties to the handle as it runs is no holder's: it stays through their last close
    child._arriving = true
    try {
      this.emit('handle', child, info)
    } finally {
      child._arriving = false
    }
  },

  // a handle's topics row follows who may write to it while it is open, so a push is checked
  // against the room as this device last applied it
  /** @private */
  _seats(child) {
    const onchange = (touched) => {
      if (touched.has('*') || touched.has('devices') || touched.has('members')) {
        this._index(child).catch(this._onerror)
      }
      // whatever a batch touched: a reorder takes back a seat it read before
      this._ousted(child).catch((err) => this.closing || this._onerror(err))
    }
    child.store.on('update', onchange)
    child._onclose(() => child.store.off('update', onchange))
    this._index(child).catch(this._onerror)
  },

  // before(me.room.notes, fn): on every handle open now and every one opened later
  /** @private */
  _hookType(ref, attach, opts) {
    const offs = new Map()
    const hook = {
      apply: (child) => {
        if (child.type !== ref.type) return
        offs.set(child, attach(child))
        child._onclose(() => offs.delete(child))
      }
    }
    this._typeHooks.add(hook)
    for (const child of [...this.children, ...this._pending]) hook.apply(child)
    const off = () => {
      this._typeHooks.delete(hook)
      for (const o of offs.values()) o()
      offs.clear()
    }
    onAbort(opts?.signal, off)
    return off
  },

  /**
   * @param {string} id
   * @param {KeyPair | { publicKey: Uint8Array, secretKey: Uint8Array } | null} keyPair
   * @returns {Promise<void>}
   * @private
   */
  async _saveKeyPair(id, keyPair, invite) {
    if (!keyPair) return
    // a reopen stamps the row: what a join keeps on it stays
    const { data: was } = await this.local.store.get('handle-keypairs', id)
    await this.local.store.put('handle-keypairs', {
      ...was,
      id,
      publicKey: keyPair.publicKey,
      secretKey: keyPair.secretKey,
      ...(invite !== undefined && { invite }),
      used: Date.now()
    })
  },

  /**
   * @param {string} id
   * @returns {Promise<{ publicKey: Uint8Array, secretKey: Uint8Array } | null>}
   * @private
   */
  async _loadKeyPair(id) {
    const { data } = await this.local.store.get('handle-keypairs', id)
    if (!data) return null
    return {
      publicKey: data.publicKey,
      secretKey: data.secretKey
    }
  }
}
