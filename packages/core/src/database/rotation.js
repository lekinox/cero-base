import c from 'compact-encoding'
import crypto from 'hypercore-crypto'
import sodium from 'sodium-universal'
import b4a from 'b4a'

import { REMOVE, COUNTERS, OWED, ASKS } from '../lib/constants.js'
import { isStamp, keyId, keysOf, hasKey, sameBytes } from '../lib/keys.js'
import { can, inTurn } from '../lib/utils.js'
import { wraps, epochEntries, seal, opened } from './encryption.js'
import { chainOf, seatChain } from './membership.js'
import { Identity } from '../identity/index.js'
import { keyPair } from '../mailbox/keys.js'
import { CeroError } from '../lib/errors.js'

const CANDIDATES = 4
const STAMPS = 16
const SENDERS = 64
const MET = 64
const ASIDE = 64
const NAMED = 'cero/named'
const stampBytes = b4a.allocUnsafe(4)

function remember(recent, value, max) {
  recent.delete(value)
  recent.add(value)
  if (recent.size > max) recent.delete(recent.values().next().value)
}

function hold(kept, key, value, max) {
  kept.delete(key)
  kept.set(key, value)
  if (kept.size > max) kept.delete(kept.keys().next().value)
}

function newest(rows) {
  let top = null
  for (const row of rows) {
    if (row.aside) continue
    if (!top || row.epoch > top.epoch) top = row
  }
  return top
}

/**
 * Epoch key rotation for a database: mint a secret, seal it to every device, announce it
 * through the log, and on every peer learn the secrets addressed to it.
 */
export class Rotation {
  /** @param {import('./index.js').Database} db */
  constructor(db) {
    this.db = db
    this.current = null
    /** @type {Promise<void> | null} Pending while a removal and its rotation go in. */
    this.carrying = null
    /** @private */
    this._queue = null
    /** @private */
    this._timer = null
    /** @private */
    this._healedFor = null
    /** @private */
    this._kept = new Map()
    /** @private */
    this._aside = new Map()
    /** @private */
    this._met = new Set()
  }

  close() {
    clearTimeout(this._timer)
    this._timer = null
  }

  /**
   * One at a time: a rotation asked for during another runs after it, sealed to the members as
   * they stand then.
   *
   * @returns {Promise<{ epoch: number }>}
   */
  rotate() {
    this._queue = inTurn(this._queue, () => this._rotate(false))
    return this._queue
  }

  /**
   * A removal by a device that may remove carries its rotation: the removal, then the key sealed
   * to the devices that stay and to those still promised a seat, with nothing else of this device
   * in between. The key is a block of its own, so it lands even when a reorder refuses the removal.
   *
   * @param {Array<[string, unknown]>} ops  A batch that takes a member or a device out.
   * @returns {Promise<number | undefined>}  What the removal's write resolves.
   */
  carry(ops) {
    this._queue = inTurn(this._queue, () => this._carry(ops))
    return this._queue
  }

  /**
   * @returns {Promise<void>} Once every rotation asked of this device so far has ended: one asked
   * after is sealed to the devices as they stand by then.
   */
  async waitSettled() {
    await this._queue?.catch(() => {})
  }

  /**
   * An applied rotation announcement: open our envelope, learn the secret, persist it.
   *
   * @param {{ epoch: number, stamp: number, wrapped: Uint8Array, commit: Uint8Array }} row
   */
  async learn(row) {
    const { keyring } = this.db
    const known = this.getSecret(row)
    if (row.aside && !known && !this._met.has(row.stamp)) {
      hold(this._aside, row.stamp, row, ASIDE)
      return
    }
    this._aside.delete(row.stamp)
    const stale = !row.aside && !known && keyring.entropy(row.stamp)
    if (stale) keyring.remove(row.stamp)
    const handed = known ? null : this._handed(row)
    const entropy = known || this._unseal(row) || handed
    if (entropy) this._met.delete(row.stamp)
    if (known) {
      const sequence = keyring.seqs.get(row.stamp) || 0
      if (row.epoch && sequence !== row.epoch) {
        keyring.add(row.stamp, known, row.epoch)
        await this._save().catch((err) => this.db._onerror(err))
      }
    } else if (
      this.current &&
      entropy &&
      this.current.stamp === row.stamp &&
      b4a.equals(entropy, this.current.entropy)
    ) {
      this.current.epoch = row.epoch
    } else if (entropy) {
      keyring.add(row.stamp, entropy, row.epoch)
      try {
        await this._save()
        this.db.emit('epoch')
      } catch (err) {
        keyring.remove(row.stamp)
        this.db._onerror(err)
      }
    } else if (stale) {
      await this._save().catch((err) => this.db._onerror(err))
    }
    this.heal()
  }

  /**
   * A block met under a key this device does not hold: a rotation set aside is opened now.
   *
   * @param {number} stamp
   * @returns {Uint8Array | null}
   */
  meet(stamp) {
    const row = this._aside.get(stamp)
    this._aside.delete(stamp)
    const entropy = row && this._unseal(row)
    if (entropy) {
      this.db.keyring.add(row.stamp, entropy, row.epoch)
      this._save().then(
        () => this.db.emit('epoch'),
        (err) => this.db._onerror(err)
      )
      return entropy
    }
    remember(this._met, stamp, MET)
    if (row) this.heal()
    return null
  }

  /**
   * A secret handed over before its announcement landed here: kept, and checked against the
   * commitment when it does.
   *
   * @param {{ epoch: number, stamp: number, entropy: Uint8Array }} epoch
   * @param {string} [from]  The device that sent it: each sender has slots of its own.
   */
  keep(epoch, from = '') {
    if (!isStamp(epoch?.stamp) || epoch.entropy?.byteLength !== 32) return
    for (const [sender, kept] of this._kept) {
      for (const stamp of kept.keys()) if (this.db.keyring.entropy(stamp)) kept.delete(stamp)
      if (kept.size === 0) this._kept.delete(sender)
    }
    if (this.db.keyring.entropy(epoch.stamp)) return
    const kept = this._kept.get(from) || new Map()
    hold(this._kept, from, kept, SENDERS)
    const candidates = kept.get(epoch.stamp) || []
    if (candidates.length >= CANDIDATES) return
    if (candidates.some((entropy) => b4a.equals(entropy, epoch.entropy))) return
    candidates.push(epoch.entropy)
    hold(kept, epoch.stamp, candidates, STAMPS)
  }

  /** @private */
  _handed(row) {
    const candidates = []
    for (const [sender, kept] of this._kept) {
      candidates.push(...(kept.get(row.stamp) ?? []))
      kept.delete(row.stamp)
      if (kept.size === 0) this._kept.delete(sender)
    }
    if (!row.commit) return null
    return candidates.find((entropy) => b4a.equals(crypto.hash(entropy), row.commit)) ?? null
  }

  /**
   * @param {Array<{ epoch: number, stamp: number, aside?: boolean, commit: Uint8Array }>} [rows]  The epoch rows, read from the view when omitted.
   * @returns {Promise<boolean>} Whether this device cannot open the log's newest key, or one set
   * aside that a block it met was written under.
   */
  async lacks(rows) {
    rows ??= await this._epochs()
    const top = newest(rows)
    return (
      (top !== null && !this.getSecret(top)) ||
      rows.some((r) => r.aside && this._met.has(r.stamp) && !this.getSecret(r))
    )
  }

  /**
   * Safety net after boot: an epoch applied but never saved, e.g. a crash between a
   * rotation's append and its save, is learned from the epochs collection.
   */
  async hydrate() {
    try {
      for (const row of await this._epochs()) {
        if (!this.getSecret(row)) await this.learn(row)
      }
    } catch {}
  }

  /**
   * The secret held for a row, if it meets the row's commitment.
   *
   * @param {{ stamp: number, commit: Uint8Array }} row
   * @returns {Uint8Array | null}
   */
  getSecret(row) {
    const { keyring } = this.db
    const entropy = keyring.entropy(row.stamp)
    const commit = entropy && row.commit ? keyring.commits.get(row.stamp) : null
    return commit && b4a.equals(commit, row.commit) ? entropy : null
  }

  /**
   * Write under the newest landed epoch whose secret this device holds, so a rotation a reorder
   * dropped is never written under.
   *
   * @param {object} [view]
   */
  async pick(view = this.db.view) {
    const { keyring } = this.db
    let top = null
    if (keyring.entropies.size > 0) {
      for await (const row of view.find(`@${this.db.ns}/epochs`, {}, { reverse: true })) {
        if (!row.aside && this.getSecret(row)) {
          top = row
          break
        }
      }
    }
    keyring.current = top ? top.stamp : 0
    keyring.seq = top ? top.epoch : 0
  }

  /** Debounced key check, with the owner's raise beside it, run at open and after every update. */
  heal() {
    const { db } = this
    if (this._timer || db.closing || db.closed) return
    this._timer = setTimeout(() => {
      this._timer = null
      const fail = (err) => db.closing || db.closed || db._onerror(err)
      this._audit().catch(fail)
      db._raise().catch(fail)
    }, 500)
  }

  /**
   * @param {{ memberId?: string } | null} device
   * @returns {Promise<{ role?: string } | null>} The member row of a device, null for none.
   * @private
   */
  async _memberRole(device) {
    return device?.memberId ? (await this.db.get('members', device.memberId)).data : null
  }

  /** @private */
  async _carry(ops) {
    const { db } = this
    const { promise, resolve } = Promise.withResolvers()
    this.carrying = promise
    try {
      await Promise.allSettled(db._writes)
      const devices = await this._staying(ops)
      const stamp = await db._write(ops, true)
      if (!devices || stamp === undefined) return stamp
      try {
        await this._rotate(false, [...devices, ...(await this._promised())])
      } catch (err) {
        if (!db.closing && !db.closed && db.behind === null) db._onerror(err)
        this.heal()
      }
      return stamp
    } catch (err) {
      if (db.closing || db.closed) throw CeroError.CLOSED('Database')
      throw err
    } finally {
      this.carrying = null
      resolve()
    }
  }

  /** @private */
  async _staying(ops) {
    const { db } = this
    const { data: devices } = await db.get('devices')
    const me = devices.find((d) => d.id === db._writerId)
    const seats = ops.map(([op, data]) => SEATS.get(op)?.(data, devices, db, me) ?? [])
    const gone = new Set((await Promise.all(seats)).flat())
    if (!me || gone.has(me.id)) return null
    if (gone.size === 0 && ops.every(([op]) => op === 'revoke')) {
      const removed = (await db.getMember(me.memberId))?.keys.removed ?? []
      const untold = ops
        .flatMap(([, data]) => keysOf(data.removed))
        .some((key) => !hasKey(removed, key))
      if (!untold) return null
    }
    const member = await this._memberRole(me)
    return can(member?.role, REMOVE) ? devices.filter((d) => d.key && !gone.has(d.id)) : null
  }

  /** @private */
  async _rotate(retried, devices) {
    const { db } = this
    db.guard()
    if (!db.writable) throw CeroError.NOT_WRITABLE('Database')
    if (db.bee.local.manifest?.version < 2) {
      throw CeroError.INVALID('rotation requires manifest v2 cores')
    }
    const { data: device } = await db.get('devices', db._writerId)
    const member = await this._memberRole(device)
    if (!can(member?.role, REMOVE)) {
      throw CeroError.REFUSED('rotate', 'rotate requires the remove permission')
    }
    const entropy = Identity.randomBytes(32)
    const stamp = this._mint()
    this.current = { entropy, stamp, epoch: 0 }
    try {
      const target = devices || (await this._devices())
      const epoch = await this._announce(stamp, entropy, seal(target, entropy))
      if (!epoch) {
        if (!retried && (await this._epochs()).some((r) => r.stamp === stamp)) {
          this.current = null
          return this._rotate(true, devices)
        }
        throw CeroError.INVALID('rotation was not applied')
      }
      db.keyring.add(stamp, entropy, epoch)
      await this.pick()
      await this._save()
      db.emit('epoch')
      return { epoch }
    } finally {
      this.current = null
    }
  }

  /** @private */
  async _devices() {
    const keyed = (await this.db.get('devices')).data.filter((d) => d.key)
    if (keyed.length === 0) throw CeroError.INVALID('cannot rotate a database with no devices')
    return [...keyed, ...(await this._promised())]
  }

  /** @private */
  async _promised() {
    const [{ data: requests }, { data: invites }] = await Promise.all([
      this.db.get('requests'),
      this.db.get('invites')
    ])
    const promised = []
    for (const row of requests) if (await this._stands(row)) promised.push(row)
    const now = Date.now()
    for (const { keys, expiresAt } of invites) {
      if (expiresAt > 0 && now > expiresAt) continue
      for (const key of keysOf(keys)) promised.push({ id: keyId(key), key })
    }
    return promised
  }

  /** @private */
  async _stands(row) {
    if (!row.promised || (row.expiresAt > 0 && Date.now() > row.expiresAt)) return false
    return this.db.dispatcher.stands(this.db.view, [row.identity, ...chainOf(row)])
  }

  /** @private */
  async _announce(stamp, entropy, wrapped) {
    const { bee } = this.db
    const from = bee.local.length
    const op = {
      epoch: 0,
      stamp,
      wrapped: c.encode(wraps, wrapped),
      createdAt: Date.now(),
      commit: crypto.hash(entropy)
    }
    await this.db._write([['rotate-key', op]], true)
    await bee.update()
    for (let i = from; i < bee.local.length; i++) {
      const raw = await bee.local.get(i, { raw: true })
      if (raw.byteLength >= 8 && raw[0] === 1 && b4a.readUInt32LE(raw, 4) === stamp) {
        throw CeroError.INVALID('announcement encrypted under its own epoch — aborting rotation')
      }
    }
    return this.current.epoch
  }

  /** @private */
  _mint() {
    for (;;) {
      sodium.randombytes_buf(stampBytes)
      const stamp = b4a.readUInt32LE(stampBytes, 0)
      if (stamp !== 0 && !this.db.keyring.entropy(stamp)) return stamp
    }
  }

  /** @private */
  _epochs() {
    return this.db.view.find(`@${this.db.ns}/epochs`, {}).toArray()
  }

  /** @private */
  _unseal(row) {
    for (const entropy of opened(this.db.identity, this.db._writerId, row.wrapped)) {
      if (entropy.byteLength !== 32) continue
      if (row.commit && b4a.equals(crypto.hash(entropy), row.commit)) return entropy
      this.db._onerror(CeroError.INVALID(`epoch ${row.epoch} envelope fails its commitment`))
    }
    return null
  }

  /** @private */
  _save() {
    return this.db.bee.local.setUserData(
      'cero/epochs',
      c.encode(epochEntries, this.db.keyring.all())
    )
  }

  /** @private */
  async _audit() {
    if (!(await this._due())) return
    this._queue = inTurn(this._queue, async () => {
      const state = await this._due()
      if (!state) return
      this._healedFor = state
      await this._rotate(false)
    })
    await this._queue
  }

  /** @private */
  async _due() {
    const state = await this._drift()
    return state === this._healedFor ? null : state
  }

  /** @private */
  async _drift() {
    const { db } = this
    if (db.closing || db.closed || this.current || db.behind !== null) return null
    const [{ data: device }, rows] = await Promise.all([
      db.get('devices', db._writerId),
      this._epochs()
    ])
    const member = await this._memberRole(device)
    const top = newest(rows)
    if (member && (await this.lacks(rows))) {
      const since = db.meta.since?.routes?.[`@${db.ns}/ask-key`]
      if (since <= (await db.dispatcher.version(db.view))) {
        const reply = keyPair(db.keyPair.secretKey).publicKey
        const lastAsk = await db._vget(ASKS, db._writerId)
        if (!lastAsk || !b4a.equals(lastAsk.reply, reply)) {
          await db._write([['ask-key', { id: db._writerId, reply }]])
        }
      }
    }
    if (!db.writable || !can(member?.role, REMOVE) || db.bee.local.manifest?.version < 2) {
      return null
    }

    const sealedOut = top !== null && !this.getSecret(top)
    const owed = await db.view.get(`@${db.ns}/${COUNTERS}`, { name: OWED })
    const unnamed = !sealedOut && !owed?.value && top !== null && !(await this._names(top))
    if (!sealedOut && !owed?.value && !unnamed) {
      this._healedFor = null
      return null
    }
    const targets = await this._devices()
    const ids = targets
      .map((target) => target.id)
      .sort()
      .join(',')
    return `${top?.stamp ?? 0}:${ids}`
  }

  /**
   * Whether the newest key is sealed to every seat. A yes is kept on this device, and the seats are read again
   * only once one of them, the members or the key changed.
   *
   * @private
   */
  async _names(top) {
    const { db } = this
    const { local } = db.bee
    const stamp = c.encode(c.uint, top.stamp)
    const seats = await db.since('devices', 'named-devices')
    const people = await db.since('members', 'named-members')
    const moved =
      seats.changes.length > 0 || people.changes.some(({ prev, next }) => !prev || !next)
    if (moved || !sameBytes(await local.getUserData(NAMED), stamp)) {
      const named = new Set(c.decode(wraps, top.wrapped).map((wrap) => wrap.id))
      const [{ data: members }, { data: devices }] = await Promise.all([
        db.get('members'),
        db.get('devices')
      ])
      const standing = new Set(members.map((m) => m.id))
      const left = ({ id, key, memberId }) =>
        key && standing.has(memberId) && !named.has(id) && !named.has(keyId(key))
      if (devices.some(left)) return false
      await local.setUserData(NAMED, stamp)
    }
    await seats.settle()
    await people.settle()
    return true
  }
}

const SEATS = new Map([
  ['del-device', (op) => [op.id]],
  ['del-writer', (op) => [keyId(op.writer)]],
  ['del-member', (op, devices) => devices.filter((d) => d.memberId === op.id).map((d) => d.id)],
  ['revoke', cuts]
])

async function cuts(op, devices, db, me) {
  const gone = []
  for (const device of devices) {
    if (!me || device.memberId !== me.memberId || !device.key) continue
    if (!(await db.dispatcher.stands(db.view, seatChain(device), op))) gone.push(device.id)
  }
  return gone
}

/**
 * @param {Array<[string, unknown]>} ops
 * @returns {boolean} Whether a batch takes a member or a device out.
 */
export function removes(ops) {
  return ops.some(([op]) => SEATS.has(op))
}
