import ReadyResource from 'ready-resource'
import safetyCatch from 'safety-catch'
import sodium from 'sodium-universal'
import b4a from 'b4a'
import c from 'compact-encoding'
import crypto from 'hypercore-crypto'
import hid from 'hypercore-id-encoding'
import Autobee from 'autobee'

import { Invite, STAMPED } from './invite.js'
import {
  Response,
  STATUS_ACCEPTED,
  STATUS_DENIED,
  tag,
  proven,
  signed,
  signer
} from './response.js'
import { Mailbox } from '../mailbox/index.js'
import { Post } from '../mailbox/post.js'
import { Identity } from '../identity/index.js'
import { wraps, opened } from '../database/encryption.js'
import { wrap } from '../database/envelope.js'
import { chainOf, linkOf } from '../database/dispatch.js'
import { getEncoding } from '../lib/spec/index.js'
import { CeroError } from '../lib/errors.js'
import { keyId, toCurvePk, tryDecode, keyedTurn } from '../lib/ids.js'
import { can, grants, isRank, isOptions, joining, INVITE, REMOVE } from '../lib/utils.js'
import { NAMESPACE, MEMBER, REFUSALS, SPENT, ASKS, MAX_PASS } from '../lib/constants.js'

const Join = getEncoding('@cero/join')
const PassEncoding = getEncoding('@cero/pass')
// what a sync follows in the log
const WATCHED = ['*', 'invites', 'requests', 'members', 'devices', ASKS]
const MAX_DELAY = 2 ** 31 - 1
// the cancel being appended, by writer: two at once on one writer append it once
const cancels = new Map()
// the join being written, by writer: two at once on one writer write it once
const writing = new Map()

/**
 * @param {{ expires: number }} row
 * @param {number} [now]
 * @returns {boolean}
 */
function expired({ expires }, now = Date.now()) {
  return expires > 0 && now > expires
}

/**
 * `grants` treats an unknown role as "no", so an app role name must fail loudly.
 *
 * @param {string} role
 */
function checkRole(role) {
  if (!isRank(role)) {
    throw CeroError.INVALID(`role '${role}' is not a rank (owner, admin, member, reader)`)
  }
}

/**
 * What does not encode, or decode, is no pass.
 *
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
function wirePass(fn) {
  try {
    return fn()
  } catch (err) {
    throw CeroError.INVALID(`not a pass: ${err.message}`)
  }
}

/** @param {Array<{ key: Uint8Array }>} devices */
function checkDevices(devices) {
  if (!Array.isArray(devices) || devices.some((d) => d?.key?.byteLength !== 32)) {
    throw CeroError.INVALID('devices are rows with a 32-byte key')
  }
}

/**
 * The invite opens the database the keys are for.
 *
 * @template {{ invite: string, key: Uint8Array }} T
 * @param {T} fields
 * @returns {T}
 */
function checkedPass(fields) {
  if (!b4a.equals(Invite.parse(fields?.invite).key, fields.key)) {
    throw new Error('its invite is for another database')
  }
  return fields
}

/**
 * @typedef {object} PassFields
 * @property {string} invite                       An invite into the database.
 * @property {Uint8Array} key                      The database's key, the one its invite opens.
 * @property {Uint8Array} encryptionKey            The database's encryption key.
 * @property {Array<{ epoch: number, stamp: number, entropy: Uint8Array }>} [epochs]  Its rotation epochs.
 * @property {Uint8Array | null} [data]            The sealer's own bytes, read only by a device that opens the pass.
 */

/**
 * An invite into a database with the keys that read it, sealed to devices: one that opens its box
 * joins with the keys in hand and waits for no answer. Unsigned, so whoever opens one holds what
 * it carries to the database's own log.
 */
export const Pass = { seal, open, fits }

/**
 * One box per device, under its device key. A key nothing can be sealed to gets none.
 *
 * @param {Array<{ key: Uint8Array }>} devices
 * @param {PassFields} fields
 * @returns {Uint8Array}
 */
function seal(devices, fields) {
  checkDevices(devices)
  const message = wirePass(() => c.encode(PassEncoding, checkedPass(fields)))
  const boxes = []
  for (const { key } of devices) {
    try {
      boxes.push({ id: keyId(key), box: Identity.seal(key, message) })
    } catch {
      // not a point on the curve: no device holds its secret
    }
  }
  return c.encode(wraps, boxes)
}

/**
 * What a pass carries, read from this device's own box.
 *
 * @param {import('../identity/index.js').Identity} identity
 * @param {Uint8Array} pass
 * @returns {PassFields | null}  Null when no box is this device's.
 */
function open(identity, pass) {
  return wirePass(() => {
    for (const message of opened(identity, identity.device.id, pass)) {
      const fields = checkedPass(c.decode(PassEncoding, message))
      return { ...fields, epochs: fields.epochs || [] }
    }
    return null
  })
}

/**
 * Whether a pass to `devices` with these keys stays within what a room keeps of one, whatever
 * invite with no data it carries: known before the invite is minted.
 *
 * @param {Array<{ key: Uint8Array }>} devices
 * @param {Omit<PassFields, 'invite'>} fields
 * @returns {boolean}
 */
function fits(devices, fields) {
  checkDevices(devices)
  const { key } = fields
  const widest = Number.MAX_SAFE_INTEGER
  const address = Identity.randomKeyPair().publicKey
  const link = { key, length: widest }
  const at = { version: STAMPED, expires: widest, stamp: widest, own: true }
  const invite = new Invite({ ...at, key, address, seed: key, link }).toString()
  const message = wirePass(() => c.encode(PassEncoding, checkedPass({ ...fields, invite })))
  // sized as seal writes it, without sealing: a box is its message and the seal around it
  const box = b4a.alloc(message.byteLength + sodium.crypto_box_SEALBYTES)
  const boxes = devices.filter((d) => toCurvePk(d.key)).map((d) => ({ id: keyId(d.key), box }))
  const state = c.state()
  wraps.preencode(state, boxes)
  return state.end <= MAX_PASS
}

/**
 * @typedef {{ publicKey: Uint8Array, secretKey: Uint8Array }} KeyPair
 *
 * @typedef {object} PairingOpts
 * @property {Mailbox} mailbox                      The device's mailbox: replies are sent from there.
 * @property {import('../database/index.js').Database} db  The database the invites open. Its `invites` collection holds them, and apply admits their joins.
 *
 * @typedef {object} InviteOpts
 * @property {string} [role]                        Role granted, at most your own. Member by default.
 * @property {number | string} [ttl]                How long it is valid: ms, or `'12h'`, `'2d'`… Never expires when omitted.
 * @property {boolean} [reuse]                      Admit more than one joiner. Otherwise spent by the first.
 * @property {boolean} [confirm]                    Its joins wait for a member to accept them, as requests.
 * @property {Uint8Array | null} [data]             The app's payload in the invite, readable before joining: `Invite.parse(invite).data`.
 * @property {string | null} [to]                   The id of the one member it is made for: nobody else joins with it. Single-use, never `confirm`.
 * @property {Uint8Array[]} [keys]                  The device keys of the member it is made `to`, handed the room's keys with it: a rotation before she comes is sealed to them.
 *
 * @typedef {object} AcceptOpts
 * @property {string} [role]                        Role granted: the invite's by default, at most the invite's.
 * @property {Uint8Array | null} [proof]            The joiner's chain to your identity, from `identity.link`: it joins as a device of yours, not as a member.
 *
 * @typedef {object} JoinOpts
 * @property {import('../identity/index.js').Identity} identity  Who joins: the member they become, and who signs the join.
 * @property {{ dispatch: { encode: Function }, meta?: { ns?: string, version?: number, start?: number, encoding?: Record<string, number> } }} spec  The database's spec: the join is one of its ops.
 * @property {KeyPair} [writer]                     Their writer keypair in the database, a fresh one by default. The join is its first block and its secret key owns the reply address: pass the same one to resume a join after a restart.
 * @property {number} [timeout]                     Deadline for the reply, in ms; `0` waits until the invite expires, or for good. Defaults to 30000.
 * @property {AbortSignal} [signal]                 Stops the join, rejecting it with `CLOSED`, as closing the mailbox does.
 * @property {(answer: JoinResult | Error) => Promise<unknown>} [keep]  Saves the answer, the keys or the `DENIED`, before the join settles: the reply stays in the mailbox until it resolves, so a join resumed with the same writer after a crash gets it again.
 *
 * @typedef {object} JoinResult
 * @property {Uint8Array} key
 * @property {Uint8Array | null} encryptionKey
 * @property {Array<{ epoch: number, stamp: number, entropy: Uint8Array }>} epochs
 * @property {KeyPair} writer                       The writer the join admitted: open the database with it.
 * @property {Uint8Array | null} proof              A device's chain to the identity it was linked under, null for a member.
 */

/**
 * Invites into a database. An invite is a record in the database; a joiner writes one signed
 * `join` op into its own writer core and announces it to the database's peers, and apply admits
 * it. The admission stays in the database until the joiner has its keys: every device of a member
 * that may invite offers them while online, and the first one read settles it for all. Under an
 * invite with an address of its own, being let in is a promise: no member and no seat until a device
 * of the joiner, holding the keys, claims its seat. Its keys are offered until a member that may
 * invite sees that device seated and settles the promise, or until the invite expires, whoever
 * reads them. A join
 * turned away with an invite the database knows, spent, revoked or older than the joiner's
 * removal, is answered the same way with `DENIED` and the reason. A `confirm` invite's joins wait
 * as rows of `requests` until a member accepts or denies one by its id.
 * Where the database's version keeps an invite's secret on its record, the invite has an address
 * of its own: its joins are sealed to it, and its answers follow the tag only that secret and the
 * joiner's reply address make. Elsewhere an invite carries the database's address.
 * `Pairing.join` is the other side: write the join, wait for the reply.
 */
export class Pairing extends ReadyResource {
  /** @param {PairingOpts} [opts] */
  constructor({ mailbox, db } = {}) {
    super()
    if (!mailbox) throw CeroError.REQUIRED('mailbox')
    if (!db) throw CeroError.REQUIRED('db')
    this.mailbox = mailbox
    this.db = db
    /** Whether this device answers the database's joins: it may invite, and invites or joiners owed an answer exist. */
    this.serving = false
    /** @private */
    this._replies = new Map() // writer id → the Post offering its keys
    /** @private */
    this._denials = new Map() // writer id → the Post telling why its join was turned away
    /** @private */
    this._keys = new Map() // writer id → the Post sending a device the keys it asked for
    /** @private */
    this._inbox = null
    /** @private */
    this._expiry = null
    /** @private */
    this._onupdate = (touched) =>
      WATCHED.some((name) => touched.has(name)) && this._sync().catch(safetyCatch)
    /** @private */
    this._onepoch = () => this._sync().catch(safetyCatch)
  }

  /** @private */
  async _open() {
    await this.mailbox.ready()
    await this.db.ready()
    await this._sync()
    this.db.on('update', this._onupdate)
    this.db.on('epoch', this._onepoch)
  }

  /** @private */
  async _close() {
    this.db.off('update', this._onupdate)
    this.db.off('epoch', this._onepoch)
    clearTimeout(this._expiry)
    this._expiry = null
    const posts = [...this._replies.values(), ...this._denials.values(), ...this._keys.values()]
    if (this._inbox) posts.push(this._inbox)
    this._replies.clear()
    this._denials.clear()
    this._keys.clear()
    this._inbox = null
    await Promise.allSettled(posts.map((post) => post.close()))
  }

  /** @private */
  async _ready() {
    if (this.closing || this.closed) throw CeroError.CLOSED('Pairing')
    if (!this.opened) await this.ready()
  }

  /**
   * Calls `op` on the row `id`, dropping a failure.
   *
   * @param {string} op
   * @param {string} id
   * @param {Record<string, unknown>} [extra]
   * @returns {Promise<unknown>}
   * @private
   */
  _call(op, id, extra) {
    return this.db.call(op, extra ? { id, ...extra } : { id }).catch(safetyCatch)
  }

  /** @private */
  _list(name) {
    // a sync still running once its database closed ends as closed, as its other reads do
    this.db.guard()
    return this.db.view.find(`@${this.db.ns}/${name}`, {}).toArray()
  }

  /**
   * Mint an invite. Returns its wire form, a z32 string.
   *
   * @param {InviteOpts} [opts]
   * @returns {Promise<string>}
   */
  async invite(opts = {}) {
    if (!isOptions(opts)) throw CeroError.INVALID('invite options are an object')
    const { role = MEMBER, ttl = 0, reuse = false, confirm = false, data = null } = opts
    // a member's id as its row has it, from any form of the identity's key
    let to = null
    if (opts.to != null) {
      try {
        to = hid.normalize(opts.to)
      } catch {
        throw CeroError.INVALID("'to' is a member's id")
      }
    }
    if (to && (reuse || confirm)) {
      throw CeroError.INVALID("an invite made 'to' a member is single-use and waits for no accept")
    }
    await this._ready()
    const inviteSince = this.db.meta.since?.types[`@${this.db.ns}/invite`] ?? {}
    // the encoder drops a field the built spec lacks: the invite would let anyone in
    if (to && !('to' in inviteSince)) throw CeroError.UNSUPPORTED("'to' in 'invites'")
    // an invite is a capability: capped at our own rank, or apply would drop the mismatch silently
    checkRole(role)
    const me = (await this.db.get('members', this.db.identity.id)).data
    // no member row yet = genesis, nothing to cap
    if (me && !grants(me.role, role)) {
      throw CeroError.DENIED(null, `role '${role}' exceeds your own role '${me.role}'`)
    }
    // a rank above member is handed out once
    if (reuse && !grants(MEMBER, role)) {
      throw CeroError.INVALID(`a reusable invite admits at most member, not '${role}'`)
    }

    // a field of an invite's row the built spec has and the database's version has reached: a write
    // carrying one it has not is refused
    const ver = await this.db.dispatcher.version(this.db.view)
    // an invite's own address needs its secret on its row: none where the built spec has no such
    // field, or the database's version has not reached it, and the invite carries the room's address
    const secret = inviteSince.secret <= ver ? crypto.randomBytes(32) : null
    const invite = Invite.create({
      ttl,
      data,
      key: this.db.key,
      address: secret ? Mailbox.getAddress(secret) : this.db.address,
      own: !!secret
    })
    invite.stamp = await this.db.write([
      [
        'add-invite',
        {
          id: b4a.toHex(invite.id),
          role,
          reuse,
          confirm,
          expires: invite.expires,
          createdAt: Date.now(),
          secret,
          to,
          // only an invite with an address of its own is spent by a removal before its rotation is sealed
          keys: to && secret && opts.keys && inviteSince.keys <= ver ? b4a.concat(opts.keys) : null
        }
      ]
    ])
    if (secret || invite.stamp > this.db.start) invite.version = STAMPED
    invite.link = { key: this.db.writerKey, length: this.db.length }
    await this._sync()
    return invite.toString()
  }

  /**
   * Revoke an invite, for every member. Needs the remove permission.
   *
   * @param {string} invite  The code, or the id its `invites` row holds.
   * @returns {Promise<boolean>}  Whether it was live.
   */
  async revoke(invite) {
    await this._ready()
    // apply refuses a revoke below REMOVE
    const me = (await this.db.get('members', this.db.identity.id)).data
    if (me && !can(me.role, REMOVE)) {
      throw CeroError.DENIED(null, 'revoking an invite needs the remove permission')
    }
    let id = (await this.db.get('invites', invite)).data ? invite : null
    if (!id) {
      try {
        id = b4a.toHex(Invite.parse(invite).id)
      } catch {
        // neither a row nor a code: no invite to name
      }
    }
    if (!id || !(await this.db.get('invites', id)).data) return false
    await this.db.call('del-invite', { id })
    await this._sync()
    return true
  }

  /**
   * Admit a join waiting on a `confirm` invite, by its id in `requests`. Every device of an
   * inviter then replies with the keys.
   *
   * @param {string} id
   * @param {AcceptOpts} [opts]
   * @returns {Promise<void>}
   */
  async accept(id, { role, proof = null } = {}) {
    const invite = await this._waiting(id)
    // apply has no clock: it would admit past the expiry
    if (expired(invite)) throw CeroError.EXPIRED()
    role = role || invite.role
    checkRole(role)
    if (!grants(invite.role, role)) {
      throw CeroError.INVALID(`role '${role}' exceeds the invite role '${invite.role}'`)
    }
    await this.db.call('accept', { id, role, proof })
  }

  /**
   * Refuse a join waiting on a `confirm` invite, by its id in `requests`, with an optional reason.
   * On a join already let in by a promise, it withdraws the promise: that needs the remove
   * permission.
   *
   * @param {string} id
   * @param {string} [reason]
   * @returns {Promise<void>}
   */
  async deny(id, reason = '') {
    const { data: row } = await this.db.get('requests', id)
    if (!row?.promised) await this._waiting(id)
    await this.db.call('deny', { id, reason })
  }

  // the invite of a join nobody has answered yet
  /** @private */
  async _waiting(id) {
    const { data: row } = await this.db.get('requests', id)
    const invite = row && !row.admitted && (await this.db.get('invites', row.invite)).data
    if (!invite) throw CeroError.UNKNOWN('request', id)
    return invite
  }

  // follow the log: the invites that ran out, the answers owed
  /** @private */
  async _sync() {
    const [{ data: me }, { data: invites }, { data: requests }, refusals, spent] =
      await Promise.all([
        this.db.get('members', this.db.identity.id),
        this.db.get('invites'),
        this.db.get('requests'),
        this._list(REFUSALS),
        this._list(SPENT)
      ])
    if (this.closing || this.closed) return
    const role = me?.role
    // behind, this device's view of the room is stale: it answers no join until it updates
    const inviter = can(role, INVITE) && this.db.behind === null
    // a promise is settled here once it is kept or void, never by a read of its keys
    const done = inviter ? await this._done(requests) : []
    for (const { id } of done) await this._call('del-request', id)
    // one reading of the clock for what is dropped and for the next wake: what runs out between
    // the two would be neither dropped nor waited for
    const now = Date.now()
    const canRemove = can(role, REMOVE)
    // apply has no clock: past its invite, a promise nobody kept is withdrawn here
    if (inviter && canRemove) {
      for (const row of requests) {
        if (row.promised && expired(row, now)) {
          await this._call('deny', row.id, { reason: 'expired' })
        }
      }
    }
    const allInvites = [...invites, ...spent]
    // past its expiry an invite is dropped, so the log stops admitting, and a spent one
    // forgotten, since no joiner uses it past then
    if (canRemove) {
      for (const row of allInvites) if (expired(row, now)) await this._call('del-invite', row.id)
    }
    this._arm([...allInvites, ...requests], now)
    const doneSet = new Set(done)
    // an admission is owed its keys until they are read; a promise, until done or past its invite
    const owed = inviter
      ? requests.filter(
          (row) => row.admitted && !(row.promised && (doneSet.has(row) || expired(row)))
        )
      : []
    const refused = inviter ? refusals : []
    await this._answer(owed, refused, role, new Map(allInvites.map((row) => [row.id, row.secret])))
    await this._deliver(await this._list(ASKS))
    // one made for a member owes no answer: her device joins with the keys it was handed
    this.serving =
      inviter &&
      (invites.some((row) => !row.to && !expired(row)) || owed.length > 0 || refused.length > 0)
    this.emit('serving', this.serving)
  }

  // the promises kept, the device each was made to sits under the member it was made to, and
  // those void, their chain standing no more as the log reads it
  /** @private */
  async _done(requests) {
    const promised = requests.filter((row) => row.promised)
    if (promised.length === 0) return []
    const { data: devices } = await this.db.get('devices')
    this.db.guard()
    const { dispatcher, view } = this.db
    const done = []
    for (const row of promised) {
      const id = keyId(row.identity)
      const seated = devices.some((d) => d.memberId === id && d.key && b4a.equals(d.key, row.key))
      if (seated || !(await dispatcher.stands(view, [row.identity, ...chainOf(row)]))) {
        done.push(row)
      }
    }
    return done
  }

  // wakes the next _sync just past the nearest expiry: expired() only holds after it
  /** @private */
  _arm(rows, now) {
    clearTimeout(this._expiry)
    this._expiry = null
    // a sync that awaited past close arms nothing: _close cleared the timer already
    if (this.closing || this.closed) return
    let next = Infinity
    for (const row of rows) {
      if (row.expires > 0 && !expired(row, now) && row.expires < next) next = row.expires
    }
    if (!Number.isFinite(next)) return
    this._expiry = setTimeout(
      () => this._sync().catch(safetyCatch),
      Math.min(next - now + 1, MAX_DELAY)
    )
  }

  // an admitted joiner is offered its keys, and a refused one the reason, by every inviter device
  // online, until one is read. Past the invite's expiry the joiner has given up: the answer owed to
  // an extra device of a member is dropped, a member who can remove drops a new one, and a refused
  // one is forgotten. A promised joiner is offered its keys until its device has seated itself: a
  // read settles nothing. An answer under an invite that has a secret is tagged with it
  /** @private */
  async _answer(owed, refused, role, secrets) {
    // a device linked under a member reads its chain off its seat, or off the promise of one
    const proofs = new Map()
    for (const { id, promised, proof } of owed) {
      proofs.set(
        id,
        (promised ? linkOf(proof) : (await this.db.get('devices', id)).data?.proof) ?? null
      )
    }
    // an answer under an invite with a secret follows the tag it makes with the reply address
    const sealRow = (row, body) => {
      const msg = c.encode(Response, body)
      const secret = secrets.get(row.invite)
      const proof = secret ? tag(msg, Mailbox.keyPair(secret).secretKey, row.reply) : null
      return proof ? b4a.concat([proof, msg]) : msg
    }
    const keys = (row) =>
      sealRow(row, {
        status: STATUS_ACCEPTED,
        reason: '',
        key: this.db.key,
        encryptionKey: this.db.encryptionKey,
        epochs: this.db.keyring.all(),
        proof: proofs.get(row.id)
      })
    const denied = (row) =>
      sealRow(row, {
        status: STATUS_DENIED,
        reason: row.reason,
        key: null,
        encryptionKey: null,
        epochs: null
      })

    // only a device that read its keys covers another: unread ones would keep each other in
    const unread = new Map(owed.map((row) => [row.id, row]))
    const expiredOwed = this._offer(this._replies, owed, keys, 'del-request')
    if (expiredOwed.length) {
      const { data: devices } = await this.db.get('devices')
      for (const row of expiredOwed) {
        const id = keyId(row.identity)
        const others = devices.filter((d) => d.memberId === id && d.id !== row.id)
        if (others.some((d) => !unread.has(d.id))) await this._call('del-request', row.id)
        else if (others.every((d) => expired(unread.get(d.id))) && can(role, REMOVE)) {
          await this._call('del-member', id)
        }
      }
    }
    for (const row of this._offer(this._denials, refused, denied, 'del-refusal')) {
      await this._call('del-refusal', row.id)
    }
  }

  // a device that asked for the keys it lacks is sent them by every seated device that holds any,
  // inviter or not, and again once that one learns another. Nothing is settled by it: the device
  // that asked closes its own row, once it opens the newest key
  /** @private */
  async _deliver(asks) {
    // a sync that awaited past close sends and receives nothing: _close closed them already
    if (this.closing || this.closed) return
    const { db } = this
    const me = db._writerId || keyId(db.writerKey)
    const epochs = db.keyring.all()
    // the devices of the members who stand, by id
    let seats = new Set()
    if (asks.length > 0 && db.behind === null) {
      const [{ data: members }, { data: devices }] = await Promise.all([
        db.get('members'),
        db.get('devices')
      ])
      const standing = new Set(members.map((m) => m.id))
      seats = new Set(devices.filter((d) => standing.has(d.memberId)).map((d) => d.id))
    }
    const stampTag = epochs.map((e) => e.stamp).join()
    const rows =
      epochs.length > 0 && seats.has(me)
        ? asks
            .filter((row) => row.id !== me && seats.has(row.id))
            // offered again when what this device holds changed
            .map(({ id, reply }) => ({
              id,
              reply,
              invite: stampTag,
              promised: true,
              expires: 0
            }))
        : []
    const answer = c.encode(Response, {
      status: STATUS_ACCEPTED,
      reason: '',
      key: db.key,
      encryptionKey: null,
      epochs
    })
    const { secretKey } = db.identity.device
    this._offer(
      this._keys,
      rows,
      (row) =>
        signed(answer, { room: db.key, to: hid.decode(row.id), writer: db.writerKey, secretKey }),
      null
    )

    const mine = asks.some((row) => row.id === me)
    if (mine && !this._inbox) {
      this._inbox = this.mailbox.receive(db.keyPair.secretKey, (message) => this._onkeys(message), {
        keep: false
      })
    } else if (!mine && this._inbox) {
      this._inbox.close().catch(safetyCatch)
      this._inbox = null
    }
    if (mine && !(await db.rotation.lacks())) await this._call('del-owed', me)
  }

  // the keys this device asked for, signed by a device seated here: anyone with the address can
  // send to it. Each secret is held to its commitment in the log and saved, and the row is closed
  // once the newest opens
  /** @private */
  async _onkeys(message) {
    const { db } = this
    // one row, the sender's own: a stranger who sends to the address costs no read of every seat
    // the device key of a writer seated here, of a member who stands, or null
    let seated = null
    if (message.byteLength > 32) {
      const { data: device } = await db.get('devices', keyId(message.subarray(0, 32)))
      if (device?.memberId && (await db.get('members', device.memberId)).data) seated = device.key
    }
    const sent = signer(message, { room: db.key, to: db.writerKey }, () => seated)
    // anyone can send to an address: what does not decode is dropped, never thrown
    const answer = sent && tryDecode(Response, sent.answer)
    if (!answer?.epochs) return false
    await db.learn(answer.epochs, keyId(sent.writer))
    await this._sync()
  }

  // posts each live row its answer once, closes those settled elsewhere or made for a row since
  // written again under another invite, returns those past expiry
  /** @private */
  _offer(posts, rows, answer, settled) {
    const live = new Map(rows.map((row) => [row.id, row.invite]))
    for (const [id, post] of posts) {
      if (live.get(id) === post.invite) continue
      posts.delete(id)
      post.close().catch(safetyCatch)
    }
    const gone = []
    for (const row of rows) {
      if (!expired(row)) {
        if (!posts.has(row.id)) {
          // kept in memory, not in the outbox: the row in the log is what outlives a restart
          const { network } = this.mailbox
          const post = new Post(network, row.reply, answer(row), { mirrors: network.mirrors })
          // the invite its answer is tagged under
          post.invite = row.invite
          posts.set(row.id, post)
          // a promise is kept by its device's own claim: whoever reads the keys, nothing is settled
          const done = row.promised ? null : settled
          ;(async () => {
            await post.ready()
            if (!done) return
            await post.delivered
            await this.db.call(done, { id: row.id })
          })().catch(safetyCatch)
        }
        continue
      }
      // a device already offering it stops: nobody waits for it any more
      posts.get(row.id)?.close().catch(safetyCatch)
      posts.delete(row.id)
      gone.push(row)
    }
    return gone
  }

  /**
   * Join with an invite: write the join into the writer's own core, announce it to the
   * database's peers, and resolve with the database's keys once a member replies.
   *
   * @param {Mailbox} mailbox
   * @param {string} invite
   * @param {JoinOpts} opts
   * @returns {Promise<JoinResult>}
   */
  static async join(
    mailbox,
    invite,
    {
      identity,
      spec,
      writer = crypto.keyPair(),
      timeout = 30000,
      signal = null,
      keep = async () => {}
    } = {}
  ) {
    const { parsed, stamp } = joinable(mailbox, invite, { identity, spec, writer })
    if (mailbox.closing || mailbox.closed) throw CeroError.CLOSED('join')
    if (!mailbox.opened) await mailbox.ready()
    // an invite with its own address proves its answers: one without a valid tag is nobody's
    const mine = parsed.own ? Mailbox.keyPair(writer.secretKey) : null
    let resolve, fail
    const answered = new Promise((res, rej) => {
      resolve = res
      fail = rej
    })
    let settling = false
    let isExpired = false
    const settle = async (answer, done) => {
      settling = true
      try {
        await keep(answer)
      } catch (err) {
        settling = false
        if (isExpired) stop(CeroError.EXPIRED())
        throw err
      }
      done(answer)
    }
    // anything else sealed to the reply address, a second answer too, is turned away: the inbox
    // keeps no row of it, and its core only when it was read back from a row kept across a restart
    const onreply = async (message) => {
      if (settling) return false
      const answer = mine ? proven(message, mine.secretKey, parsed.address) : message
      const res = answer && tryDecode(Response, answer)
      if (res?.status === STATUS_DENIED) {
        await settle(CeroError.DENIED(res.reason || null), fail)
      } else if (
        res?.key &&
        b4a.equals(res.key, parsed.key) &&
        // the database key is no secret, every mirror holds it: the encryption key must own the invite's address
        (mine ||
          (res.encryptionKey && b4a.equals(Mailbox.getAddress(res.encryptionKey), parsed.address)))
      ) {
        const { key, encryptionKey, epochs, proof = null } = res
        await settle({ key, encryptionKey, epochs: epochs || [], writer, proof }, resolve)
      } else {
        return false
      }
    }

    // in the network's store, which every connection replicates: open the database from it
    const { network } = mailbox
    const core = coreOf(network.store, writer)
    // a reply read no longer than the join waits for it
    const reads = timeout > 0 ? { timeout: Math.min(timeout, 30000) } : {}
    const inbox = mailbox.receive(writer.secretKey, onreply, { keep: false, ...reads })
    // the database pulls the join in like any optimistic append, from us or from a mirror
    const post = new Post(network, parsed.key, null, { core, mirrors: network.mirrors })
    // its inbox closes the moment it stops, so one that joins again at once with this writer waits for the row
    // a reply being read may yet leave
    const stop = (err) => {
      inbox.close().catch(safetyCatch)
      fail(err)
    }
    const onabort = () => stop(CeroError.CLOSED('join'))
    if (signal?.aborted) onabort()
    signal?.addEventListener('abort', onabort)
    mailbox.once('close', onabort)
    const timer = timeout > 0 ? setTimeout(() => stop(CeroError.TIMEOUT('join')), timeout) : null
    const left = parsed.expires - Date.now()
    // Node's setTimeout overflows past ~24.8 days: a longer ttl expires at the next resume
    const expiry =
      parsed.expires && left < MAX_DELAY
        ? setTimeout(() => {
            // a reply being kept as the invite runs out settles the join: the device it answers is let in
            isExpired = true
            if (!settling) stop(CeroError.EXPIRED())
          }, left)
        : null
    written(core, spec, stamp, parsed, identity, writer)
      .then(() => post.ready())
      .catch((err) => fail(CeroError.NETWORK_ERROR(err.message)))
    try {
      return await answered
    } finally {
      clearTimeout(timer)
      clearTimeout(expiry)
      signal?.removeEventListener('abort', onabort)
      mailbox.off('close', onabort)
      await Promise.allSettled([inbox.close(), post.close()])
    }
  }

  /**
   * Write the join into the writer's own core and stop there: nothing is announced and no reply
   * is waited for. A device that holds the database's keys opens it with this writer and applies
   * its own join; `Pairing.join` with the same writer goes on from it and writes nothing more.
   *
   * @param {Mailbox} mailbox
   * @param {string} invite
   * @param {{ identity: JoinOpts['identity'], spec: JoinOpts['spec'], writer: KeyPair }} opts
   * @returns {Promise<void>}
   */
  static async write(mailbox, invite, { identity, spec, writer } = {}) {
    const { parsed, stamp } = joinable(mailbox, invite, { identity, spec, writer })
    if (mailbox.closing || mailbox.closed) throw CeroError.CLOSED('join')
    if (!mailbox.opened) await mailbox.ready()
    const core = coreOf(mailbox.network.store, writer)
    try {
      await written(core, spec, stamp, parsed, identity, writer)
    } finally {
      await core.close()
    }
  }

  /**
   * Take back a join that waits for a member: the writer's own core says so after its join, and
   * the database drops the request unless a member let it in first. Announced as the join was.
   * Called again with the same writer, it announces the cancel already written.
   *
   * @param {Mailbox} mailbox
   * @param {string} invite
   * @param {{ spec: JoinOpts['spec'], writer: KeyPair }} opts  The writer that joined.
   * @returns {Promise<void>}  Resolves once a peer or a mirror holds it, rejects `CLOSED` when the mailbox closes first.
   */
  static async cancel(mailbox, invite, { spec, writer }) {
    if (mailbox.closing || mailbox.closed) throw CeroError.CLOSED('cancel')
    const { network } = mailbox
    let onclose = null
    const closed = new Promise((resolve, reject) => {
      onclose = () => reject(CeroError.CLOSED('cancel'))
    })
    closed.catch(safetyCatch)
    mailbox.once('close', onclose)
    const core = coreOf(network.store, writer)
    let post = null
    try {
      await core.ready()
      // a writer that wrote no join has nothing to take back
      if (core.length === 0) return
      // stamped as the join was: a room older than the cancel skips it on every build, and none
      // of its devices is put behind
      const { ns = NAMESPACE, start = 1, encoding } = spec.meta || {}
      const parsed = Invite.parse(invite)
      const stamp = parsed.stamp || start
      const id = keyId(core.key)
      let appending = cancels.get(id)
      if (!appending) {
        const body = spec.dispatch.encode(
          `@${ns}/cancel-join`,
          { id },
          { version: encoding?.[stamp] }
        )
        const op = wrap(stamp, body)
        appending = (async () => {
          const at = await core.getUserData('cero/cancel')
          if (at && c.decode(c.uint, at) === core.length) return
          await core.append(Autobee.encodeValue(op, { optimistic: true, encrypted: true }))
          await core.setUserData('cero/cancel', c.encode(c.uint, core.length))
        })().finally(() => cancels.delete(id))
        cancels.set(id, appending)
      }
      await appending
      post = new Post(network, parsed.key, null, { core, mirrors: network.mirrors })
      await Promise.race([post.ready().then(() => post.delivered), closed])
    } finally {
      mailbox.off('close', onclose)
      await (post || core).close().catch(safetyCatch)
    }
  }
}

/**
 * A join's payload: sealed to the invite's address, so only those who hold its row read who joins,
 * every member for an invite that carries the database's address; proven by the invite over the
 * writer; signed by the joiner's device, under its chain to the identity, for this writer and reply
 * address. An invite with an address of its own is named in the clear, so apply finds its secret.
 *
 * @param {Invite} invite
 * @param {import('../identity/index.js').Identity} identity
 * @param {Uint8Array} writer
 * @param {Uint8Array} reply
 * @returns {{ box: Uint8Array, invite?: Uint8Array }}
 */
export function sealJoin(invite, identity, writer, reply) {
  const join = {
    invite: invite.id,
    reply,
    signature: invite.prove(writer),
    proof: identity.sign(joining(invite.key, invite.id, writer, reply)),
    ts: Date.now()
  }
  const box = crypto.encrypt(c.encode(Join, join), invite.address)
  return invite.own ? { box, invite: invite.id } : { box }
}

// what a join is made with, checked before anything is written: its invite, and the stamp it takes
function joinable(mailbox, invite, { identity, spec, writer }) {
  if (!mailbox) throw CeroError.REQUIRED('mailbox')
  if (typeof identity?.sign !== 'function') throw CeroError.REQUIRED('identity')
  if (!spec?.dispatch) throw CeroError.REQUIRED('spec')
  if (writer?.publicKey?.byteLength !== 32 || writer.secretKey?.byteLength !== 64) {
    throw CeroError.INVALID('writer must be a keypair')
  }
  const parsed = Invite.parse(invite)
  if (parsed.expired) throw CeroError.EXPIRED()
  // an invite with no stamp was minted before invites carried one: at the start
  const { version = 1, start = 1 } = spec.meta || {}
  const stamp = parsed.stamp || start
  if (stamp > version) throw CeroError.BEHIND(stamp)
  return { parsed, stamp }
}

// a writer's core in the network's store, which every connection replicates
function coreOf(store, writer) {
  return store.get({
    keyPair: writer,
    manifest: { version: store.manifestVersion, signers: [{ publicKey: writer.publicKey }] }
  })
}

// one join per invite in the writer's core: a resumed join finds its own, a fresh invite adds
// another. Plain, since the joiner has no key yet, and linked to the invite's node, so no member
// applies it before the invite. Written as of its invite's stamp
function written(core, spec, stamp, invite, identity, writer) {
  return keyedTurn(writing, b4a.toHex(writer.publicKey), async () => {
    await core.ready()
    const prev = await core.getUserData('cero/join')
    if (prev && b4a.equals(prev, invite.id)) return
    const { ns = NAMESPACE, encoding } = spec.meta || {}
    const payload = sealJoin(invite, identity, core.key, Mailbox.getAddress(writer.secretKey))
    const body = spec.dispatch.encode(`@${ns}/join`, payload, { version: encoding?.[stamp] })
    await core.append(
      Autobee.encodeValue(wrap(stamp, body), {
        optimistic: true,
        encrypted: true,
        links: [invite.link]
      })
    )
    await core.setUserData('cero/join', invite.id)
  })
}
