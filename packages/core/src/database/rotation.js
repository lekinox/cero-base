import c from 'compact-encoding'
import crypto from 'hypercore-crypto'
import sodium from 'sodium-universal'
import b4a from 'b4a'
import hid from 'hypercore-id-encoding'

import { REMOVE, COUNTERS, OWED, ASKS } from '../lib/constants.js'
import { keyId } from '../lib/ids.js'
import { can, inTurn } from '../lib/utils.js'
import { wraps, epochEntries, seal, opened } from './encryption.js'
import { chainOf, seatChain, keysOf } from './dispatch.js'
import { Identity } from '../identity/index.js'
import { keyPair } from '../mailbox/inbox.js'
import { CeroError } from '../lib/errors.js'

// the secrets one sender handed over for a stamp before its row landed, and its stamps waiting
const CANDIDATES = 4
const STAMPS = 16
const SENDERS = 64
// the blocks met under a key no row holds yet: any writer can append under any stamp
const MET = 64
// the rotations set aside that no block under them has needed yet
const ASIDE = 64
const stampBuf = b4a.allocUnsafe(4)

/**
 * Move `key` to the newest end of a bounded set or map, dropping the oldest past `max`.
 *
 * @param {Set<unknown> | Map<unknown, unknown>} col
 * @param {unknown} key
 * @param {number} max
 * @param {unknown} [val]  The value a map keeps under `key`; none for a set.
 */
function lru(col, key, max, val) {
  col.delete(key)
  if (val === undefined) col.add(key)
  else col.set(key, val)
  if (col.size > max) col.delete(col.keys().next().value)
}

function newest(rows) {
  let top = null
  for (const r of rows) if (!r.aside && (!top || r.epoch > top.epoch)) top = r
  return top
}

/**
 * @param {unknown} s
 * @returns {boolean} Whether `s` is a nonzero 32-bit epoch stamp.
 */
const isStamp = (s) => Number.isInteger(s) && s > 0 && s <= 0xffffffff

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
    this._kept = new Map() // sender → stamp → the secrets it handed over before the row landed
    /** @private */
    this._aside = new Map() // stamp → a row set aside, opened once a block under it is met
    /** @private */
    this._met = new Set() // stamps of blocks met under a key this device does not hold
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
    return (this._queue = inTurn(this._queue, () => this._rotate(false)))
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
    return (this._queue = inTurn(this._queue, () => this._carry(ops)))
  }

  /**
   * @returns {Promise<void>} Once every rotation asked of this device so far has ended: one asked
   * after is sealed to the devices as they stand by then.
   */
  async settled() {
    await this._queue?.catch(() => {})
  }

  /**
   * An applied rotation announcement: open our envelope, learn the secret, persist it.
   *
   * @param {{ epoch: number, stamp: number, wrapped: Uint8Array, commit: Uint8Array }} row
   */
  async learn(row) {
    const { keyring } = this.db
    const known = this.held(row)
    if (row.aside && !known && !this._met.has(row.stamp)) {
      lru(this._aside, row.stamp, ASIDE, row)
      return
    }
    this._aside.delete(row.stamp)
    // a counted rotation took its stamp from one set aside: that key reads nothing any more
    const stale = !row.aside && !known && keyring.entropy(row.stamp)
    if (stale) keyring.remove(row.stamp)
    let handed = null
    if (!known) {
      const candidates = []
      for (const [sender, kept] of this._kept) {
        const list = kept.get(row.stamp)
        if (list) candidates.push(...list)
        kept.delete(row.stamp)
        if (kept.size === 0) this._kept.delete(sender)
      }
      if (row.commit) {
        handed = candidates.find((entropy) => b4a.equals(crypto.hash(entropy), row.commit)) ?? null
      }
    }
    const entropy = known || this._unseal(row) || handed
    if (entropy) this._met.delete(row.stamp)
    if (known) {
      const prevSeq = keyring.seqs.get(row.stamp) || 0
      keyring.add(row.stamp, known, row.epoch) // re-applied, the sequence may be news
      if (row.epoch && prevSeq !== row.epoch) {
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
        // an epoch we cannot reload after a restart must not be used for writes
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
      // kept like any key it holds: a restart still reads with it, and it is handed to a device that asks
      this._save().then(
        () => this.db.emit('epoch'),
        (err) => this.db._onerror(err)
      )
      return entropy
    }
    lru(this._met, stamp, MET)
    // one set aside it was not sealed to: a device that holds it is asked
    if (row) this.heal()
    return null
  }

  /**
   * A secret handed over before its announcement landed here: kept, and checked against the
   * commitment when it does.
   *
   * @param {{ epoch: number, stamp: number, entropy: Uint8Array }} e
   * @param {string} [from]  The device that sent it: each sender has slots of its own.
   */
  keep(e, from = '') {
    if (!isStamp(e?.stamp) || e.entropy?.byteLength !== 32) return
    // a seated device can hand this one anything: bounded per sender, and a forged one never
    // pushes out the real one
    for (const [sender, kept] of this._kept) {
      for (const stamp of kept.keys()) if (this.db.keyring.entropy(stamp)) kept.delete(stamp)
      if (kept.size === 0) this._kept.delete(sender)
    }
    if (this.db.keyring.entropy(e.stamp)) return
    const kept = this._kept.get(from) || new Map()
    lru(this._kept, from, SENDERS, kept)
    const list = kept.get(e.stamp) || []
    if (list.length >= CANDIDATES || list.some((x) => b4a.equals(x, e.entropy))) return
    list.push(e.entropy)
    lru(kept, e.stamp, STAMPS, list)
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
      (top !== null && !this.held(top)) ||
      rows.some((r) => r.aside && this._met.has(r.stamp) && !this.held(r))
    )
  }

  /**
   * Safety net after boot: an epoch applied but never saved, e.g. a crash between a
   * rotation's append and its save, is learned from the epochs collection.
   */
  async hydrate() {
    try {
      for (const row of await this._epochs()) if (!this.held(row)) await this.learn(row)
    } catch {
      // rows past our newest epoch hydrate via apply
    }
  }

  /**
   * The secret held for a row, if it meets the row's commitment.
   *
   * @param {{ stamp: number, commit: Uint8Array }} row
   * @returns {Uint8Array | null}
   */
  held(row) {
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
        if (!row.aside && this.held(row)) {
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
      // one its database closed under says nothing: it runs again at the next open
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
    let done = null
    this.carrying = new Promise((resolve) => (done = resolve))
    try {
      // a write on its way goes in first
      await Promise.allSettled(db._writes)
      const devices = await this._staying(ops)
      const stamp = await db._write(ops, true)
      if (!devices || stamp === undefined) return stamp
      try {
        // the promised are read now: the removal took those that stood on what it removed
        await this._rotate(false, [...devices, ...(await this._promised())])
      } catch (err) {
        // the removal is in: the key check rotates. Behind, it says nothing, as that check does
        if (!db.closing && !db.closed && db.behind === null) db._onerror(err)
        this.heal()
      }
      return stamp
    } catch (err) {
      if (db.closing || db.closed) throw CeroError.CLOSED('Database')
      throw err
    } finally {
      this.carrying = null
      done()
    }
  }

  // the devices a removal leaves, read before it is appended, or null when this device carries no
  // rotation: its own seat goes, or its member may not remove
  /** @private */
  async _staying(ops) {
    const { db } = this
    const { data: devices } = await db.get('devices')
    const me = devices.find((d) => d.id === db._writerId)
    const gone = new Set(
      (
        await Promise.all(ops.map(([op, data]) => SEATS.get(op)?.(data, devices, db, me) ?? []))
      ).flat()
    )
    if (!me || gone.has(me.id)) return null
    // a removed key told for the first time rotates, seat or none: the root hands every device the key
    if (gone.size === 0 && ops.every(([op]) => op === 'revoke')) {
      const { removed } = await db.told(me.memberId)
      const hasNew = ops
        .flatMap(([, op]) => keysOf(op.removed))
        .some((key) => !removed.some((k) => b4a.equals(k, key)))
      if (!hasNew) return null
    }
    const member = await this._memberRole(me)
    return can(member?.role, REMOVE) ? devices.filter((d) => d.key && !gone.has(d.id)) : null
  }

  /** @private */
  async _rotate(retried, devices) {
    const { db } = this
    db.guard()
    if (!db.writable) throw CeroError.NOT_WRITABLE('Database')
    // manifest v1 blocks carry no key id, rotating there is a silent downgrade
    if (db.bee.local.manifest?.version < 2) {
      throw CeroError.INVALID('rotation requires manifest v2 cores')
    }
    // apply sets one aside, never the key: only a reorder may make one
    const member = await this._memberRole((await db.get('devices', db._writerId)).data)
    if (!can(member?.role, REMOVE)) {
      throw CeroError.REFUSED('rotate', 'rotate requires the remove permission')
    }
    // claimed synchronously; the keyring learns the secret only after the announcement flushed
    const entropy = Identity.randomBytes(32)
    const stamp = this._mint()
    this.current = { entropy, stamp, epoch: 0 }
    try {
      const target = devices || (await this._devices())
      const epoch = await this._announce(stamp, entropy, seal(target, entropy))
      if (!epoch) {
        // a stamp collision (~2^-32, or an adversarial pre-claim) is not a refusal
        if (!retried && (await this._epochs()).some((r) => r.stamp === stamp)) {
          this.current = null
          return this._rotate(true, devices)
        }
        // permission is refused before the append, so the dry-run missed something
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

  // every seated device, readers' too: a member keeps reading on each of its devices. And every
  // device promised a seat: let in before a rotation, it reads on once it has taken it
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
    // a seat handed its member the keys before any device of hers asked: sealed to them until she comes
    for (const { keys, expires } of invites) {
      if (expires > 0 && now > expires) continue
      for (const key of keysOf(keys)) promised.push({ id: keyId(key), key })
    }
    return promised
  }

  // a promise stands while its invite lasts and the chain it stands on does, as the log reads it
  /** @private */
  async _stands(row) {
    if (!row.promised || (row.expires > 0 && Date.now() > row.expires)) return false
    return this.db.dispatcher.stands(this.db.view, [row.identity, ...chainOf(row)])
  }

  // resolves the sequence apply assigned, 0 if it never applied
  /** @private */
  async _announce(stamp, entropy, wrapped) {
    const { bee } = this.db
    const from = bee.local.length
    const op = {
      epoch: 0, // sequence assigned deterministically at apply time
      stamp,
      wrapped: c.encode(wraps, wrapped),
      createdAt: Date.now(),
      commit: crypto.hash(entropy)
    }
    await this.db._write([['rotate-key', op]], true)
    await bee.update()
    // a block appended during a rotation must not carry the stamp it announces
    for (let i = from; i < bee.local.length; i++) {
      const raw = await bee.local.get(i, { raw: true })
      // the epoch stamp autobee's encryption writes into every block header
      if (raw.byteLength >= 8 && raw[0] === 1 && b4a.readUInt32LE(raw, 4) === stamp) {
        throw CeroError.INVALID('announcement encrypted under its own epoch — aborting rotation')
      }
    }
    return this.current.epoch
  }

  // a fresh nonzero stamp no known epoch uses
  /** @private */
  _mint() {
    for (;;) {
      sodium.randombytes_buf(stampBuf)
      const stamp = b4a.readUInt32LE(stampBuf, 0)
      if (stamp !== 0 && !this.db.keyring.entropy(stamp)) return stamp
    }
  }

  /** @private */
  _epochs() {
    return this.db.view.find(`@${this.db.ns}/epochs`, {}).toArray()
  }

  // every envelope addressed to us is tried, a bad one must not lock us out
  /** @private */
  _unseal(row) {
    for (const entropy of opened(this.db.identity, this.db._writerId, row.wrapped)) {
      if (entropy.byteLength !== 32) continue
      // a secret failing the row's commitment means the rotator sealed different ones
      if (row.commit && b4a.equals(crypto.hash(entropy), row.commit)) return entropy
      this.db._onerror(CeroError.INVALID(`epoch ${row.epoch} envelope fails its commitment`))
    }
    return null
  }

  // known epoch secrets to local userData (device-only, never replicates)
  /** @private */
  _save() {
    return this.db.bee.local.setUserData(
      'cero/epochs',
      c.encode(epochEntries, this.db.keyring.all())
    )
  }

  // a rotation seals for the rotator's view of the members; REMOVE-capable devices rotate
  // when the log owes one, someone taken out since the newest key may hold it, when the newest
  // key does not name a seated device, or when its envelope for them does not open: a rotator
  // must not seal anyone who could heal it out
  /** @private */
  async _audit() {
    if (!(await this._due())) return
    // decided again once it holds the queue: a removal carried meanwhile brought its key
    this._queue = inTurn(this._queue, async () => {
      const state = await this._due()
      if (!state) return
      this._healedFor = state
      await this._rotate(false)
    })
    await this._queue
  }

  // the (epoch, devices) state a rotation is due for, one attempt each: a failing rotate must
  // not loop
  /** @private */
  async _due() {
    const state = await this._drift()
    return state === this._healedFor ? null : state
  }

  /** @private */
  async _drift() {
    const { db } = this
    // behind, the membership this device sees is stale: the devices that read everything rotate
    if (db.closing || db.closed || this.current || db.behind !== null) return null
    const [{ data: device }, rows] = await Promise.all([
      db.get('devices', db._writerId),
      this._epochs()
    ])
    const me = await this._memberRole(device)
    const top = newest(rows)
    // a device that lacks a key asks for them from its own core. Its row stands until it closes it:
    // asking again changes nothing, and appends nothing
    if (me && (await this.lacks(rows))) {
      const since = db.meta.since?.routes?.[`@${db.ns}/ask-key`]
      if (since <= (await db.dispatcher.version(db.view))) {
        const reply = keyPair(db.keyPair.secretKey).publicKey
        const asked = await db._vget(ASKS, db._writerId)
        if (!asked || !b4a.equals(asked.reply, reply)) {
          await db._write([['ask-key', { id: db._writerId, reply }]])
        }
      }
    }
    if (!db.writable || !can(me?.role, REMOVE) || db.bee.local.manifest?.version < 2) return null

    const sealedOut = top !== null && !this.held(top)
    const owed = await db.view.get(`@${db.ns}/${COUNTERS}`, { name: OWED })
    // a seated device of a member who stands that the newest key does not name: its join crossed
    // a rotation, or a removal that sealed it out was refused
    let unnamed = false
    if (!sealedOut && !owed?.value && top) {
      const named = new Set(c.decode(wraps, top.wrapped).map((w) => w.id))
      const [{ data: members }, { data: devices }] = await Promise.all([
        db.get('members'),
        db.get('devices')
      ])
      const standing = new Set(members.map((m) => m.id))
      unnamed = devices.some(
        (d) => d.key && standing.has(d.memberId) && !named.has(d.id) && !named.has(keyId(d.key))
      )
    }
    if (!sealedOut && !owed?.value && !unnamed) {
      this._healedFor = null
      return null
    }
    return `${top?.stamp ?? 0}:${(await this._devices())
      .map((d) => d.id)
      .sort()
      .join(',')}`
  }
}

// the seats an op takes out: a device by its row or by its writer, a member's every device, and
// those of the teller's member a revoke leaves standing on no chain
const SEATS = new Map([
  ['del-device', (op) => [op.id]],
  ['del-writer', (op) => [keyId(op.writer)]],
  ['del-member', (op, devices) => devices.filter((d) => d.memberId === op.id).map((d) => d.id)],
  ['revoke', cuts]
])

async function cuts(op, devices, db, me) {
  const gone = []
  for (const d of devices) {
    if (!me || d.memberId !== me.memberId || !d.key) continue
    if (!(await db.dispatcher.stands(db.view, seatChain(d), op))) gone.push(d.id)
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
