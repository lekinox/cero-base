import b4a from 'b4a'
import c from 'compact-encoding'
import crypto from 'hypercore-crypto'
import hid from 'hypercore-id-encoding'

import {
  ASKS,
  ASSIGN,
  COUNTERS,
  EPOCHS,
  INVITE,
  MAX_PASS,
  OWED,
  OWNER,
  PASSES,
  REFUSALS,
  REMOVALS,
  REMOVE,
  SPENT,
  STATUS,
  WRITE
} from '../lib/constants.js'
import { can, isRank, grants, outranks, admission, joining } from '../lib/utils.js'
import { tryDecode } from '../lib/encoding.js'
import { CeroError } from '../lib/errors.js'
import { keyId, keysOf, hasKey, isStamp } from '../lib/keys.js'
import { getEncoding } from '../lib/spec/index.js'
import { Identity } from '../identity/index.js'
import { Invite } from '../pairing/invite.js'
import { keyPair } from '../mailbox/keys.js'
import { wraps } from './encryption.js'

const Join = getEncoding('@cero/join')
const isKey = (b) => b?.byteLength === 32
const MAX_REMOVED = 64

export const chainOf = ({ key, proof }) => [...Identity.chain(proof).slice(1), key]
export const linkOf = (proof) => (Identity.verify(proof, null) ? proof : null)
export const leftId = (memberId) => `left:${memberId}`
export const toldId = (memberId) => `told:${memberId}`
export const seatChain = (device) => [
  hid.decode(device.memberId),
  ...keysOf(device.chain),
  device.key
]

/**
 * Refuses the op unless `ok`: a refusal discards the writer's batch on every peer.
 *
 * @param {unknown} allowed
 * @param {string} rule  The rule a refusal names.
 * @param {string} [message]
 */
export function must(allowed, rule, message) {
  if (!allowed) throw CeroError.REFUSED(rule, message)
}

export const writerIdOf = (ctx) => ctx.writerId ?? (ctx.key ? keyId(ctx.key) : null)

export function registerMembership(db, { add, load, save, pick, hooked, bump, versionOf }) {
  const { ns, root } = db
  const { since } = db.meta
  const { ASKING } = STATUS
  const col = (name) => `@${ns}/${name}`
  const countersCol = col(COUNTERS)
  const removals = col(REMOVALS)
  const refusals = col(REFUSALS)
  const spent = col(SPENT)
  const asks = col(ASKS)
  const passes = col(PASSES)
  const membersCol = col('members')
  const devicesCol = col('devices')
  const invites = col('invites')
  const requests = col('requests')
  const epochsCol = col(EPOCHS)

  const allRows = (view, path) => view.find(path, {}).toArray()
  const rowOf = (view, path, id) => view.get(path, { id })
  const deleteRow = (view, path, id) => view.delete(path, { id })
  const getMember = (view, id) => rowOf(view, membersCol, id)
  const getDevice = (view, id) => rowOf(view, devicesCol, id)
  const memberDevices = async (view, memberId) =>
    (await allRows(view, devicesCol)).filter((d) => d.memberId === memberId)
  const seatWriter = (ctx, writer) => ctx.host.addWriter(writer, { isIndexer: true })

  async function author(ctx) {
    const writerId = writerIdOf(ctx)
    if (ctx.auth && writerId) {
      const cached = ctx.auth.get(writerId)
      if (cached !== undefined) return cached
    }
    const memberId = writerId ? ((await getDevice(ctx.view, writerId))?.memberId ?? null) : null
    const role = memberId ? ((await getMember(ctx.view, memberId))?.role ?? null) : null
    const who = role ? { memberId, role } : { memberId: null, role: null }
    if (ctx.auth && writerId && role) ctx.auth.set(writerId, who)
    return who
  }

  const roleOf = async (ctx) => (await author(ctx)).role
  const boundElsewhere = async (view, writer, memberId) => {
    const device = await getDevice(view, keyId(writer))
    return !!device && device.memberId !== memberId
  }
  const orphans = async (view, id) => {
    const members = await allRows(view, membersCol)
    return members.length > 1 && !members.some((m) => m.id !== id && m.role === OWNER)
  }

  const owe = (view, value = 1) => view.insert(countersCol, { name: OWED, value })
  const hasSince = async (view, type, field) =>
    since?.types[`@${ns}/${type}`]?.[field] <= (await versionOf(view))

  const recordRemoval = async (ctx, id, by, extra) => {
    const index = (await ctx.view.get(countersCol, { name: 'invites' }))?.value ?? 0
    await ctx.view.insert(removals, { id, index, by, ...extra })
  }

  const addMember = (ctx, id, key, role, ts) =>
    save(ctx, 'put', 'members', { id, key, role, createdAt: ts, updatedAt: ts })

  async function seat(ctx, writer, memberId, ts, deviceKey, proof, verified) {
    const id = keyId(writer)
    const keys = Identity.chain(verified).slice(1)
    return save(ctx, 'put', 'devices', {
      id,
      memberId,
      createdAt: ts,
      updatedAt: ts,
      key: deviceKey,
      proof: proof ?? (await getDevice(ctx.view, id))?.proof ?? null,
      chain: keys.length ? b4a.concat(keys) : null
    })
  }

  async function drop(ctx, name, id) {
    const registered = pick('del', ctx)
    const existing = registered ? await rowOf(ctx.view, col(name), id) : null
    await hooked(existing ? registered : null, { op: 'del', name, id, existing }, ctx, () =>
      deleteRow(ctx.view, col(name), id)
    )
  }

  async function stands(view, [identity, ...keys], telling) {
    const memberId = keyId(identity)
    const told = await rowOf(view, removals, toldId(memberId))
    const removed = [...keysOf(told?.removed), ...keysOf(telling?.removed)]
    let cutAt = -1
    for (let i = 0; i < keys.length; i++) {
      const removal = await rowOf(view, removals, keyId(keys[i]))
      if (removal && removal.by !== memberId) return false
      if (removal || hasKey(removed, keys[i])) cutAt = i
    }
    if (cutAt < 0) return true
    const standing = root
      ? (await memberDevices(view, memberId)).filter((d) => d.key).map((d) => d.key)
      : keysOf(telling ? telling.standing : told?.standing)
    return keys.slice(cutAt + 1).some((k) => hasKey(standing, k))
  }

  const requestStands = (view, row) => stands(view, [row.identity, ...chainOf(row)])

  async function sat(view, { identity, key: deviceKey }) {
    const devices = await memberDevices(view, keyId(identity))
    return devices.some((d) => d.key && b4a.equals(d.key, deviceKey))
  }

  async function promised(view, identity) {
    return (await allRows(view, requests))
      .filter((row) => row.promised && b4a.equals(row.identity, identity))
      .sort((a, b) => a.index - b.index)
  }

  async function forget(ctx, row) {
    if (!row) return
    await drop(ctx, 'requests', row.id)
    if (row.promised) await owe(ctx.view)
  }

  async function refuse(
    ctx,
    { id, reply, expiresAt, invite, identity = null },
    reason,
    last = false
  ) {
    if (await rowOf(ctx.view, requests, id)) return
    if (last) {
      for (const row of await allRows(ctx.view, refusals)) {
        const same = identity ? row.identity && b4a.equals(row.identity, identity) : row.spent
        if (row.invite === invite && same) await deleteRow(ctx.view, refusals, row.id)
      }
    }
    await ctx.view.insert(refusals, {
      id,
      reply,
      reason,
      expiresAt,
      invite,
      spent: last && !identity,
      identity
    })
  }

  async function withdraw(ctx, row) {
    if (!row?.promised || (await sat(ctx.view, row))) return forget(ctx, row)
    await forget(ctx, row)
    await refuse(ctx, row, 'removed')
  }

  async function withdrawMatching(ctx, matches) {
    for (const row of await allRows(ctx.view, requests)) {
      if ((row.status === ASKING || row.promised) && (await matches(row))) await withdraw(ctx, row)
    }
  }

  async function clearSeat(ctx, id) {
    await ctx.host.removeWriter(hid.decode(id))
    await drop(ctx, 'devices', id)
    await deleteRow(ctx.view, asks, id)
  }

  async function evictDevice(ctx, id, forgetRequest = true) {
    await clearSeat(ctx, id)
    await owe(ctx.view)
    if (forgetRequest) await forget(ctx, await rowOf(ctx.view, requests, id))
    else await drop(ctx, 'requests', id)
  }

  async function spend(ctx, invite, reason) {
    await drop(ctx, 'invites', invite.id)
    await ctx.view.insert(spent, {
      id: invite.id,
      reason,
      expiresAt: invite.expiresAt || 0,
      secret: invite.secret,
      confirm: invite.confirm
    })
    if (invite.to && reason !== 'spent') await owe(ctx.view)
    for (const request of await allRows(ctx.view, requests)) {
      if (request.invite !== invite.id) continue
      const kept =
        request.status === STATUS.ADMITTED &&
        (!request.promised ||
          reason === 'spent' ||
          (reason === 'removed' && (request.accepted || (await sat(ctx.view, request)))))
      if (kept) continue
      await forget(ctx, request)
      await refuse(ctx, request, reason)
    }
  }

  async function shut(ctx) {
    for (const invite of await allRows(ctx.view, invites)) {
      if (invite.secret && !invite.confirm) await spend(ctx, invite, 'removed')
    }
    for (const row of await allRows(ctx.view, requests)) {
      if (
        !row.promised ||
        row.accepted ||
        (await rowOf(ctx.view, invites, row.invite)) ||
        (await rowOf(ctx.view, spent, row.invite))?.confirm ||
        (await sat(ctx.view, row))
      ) {
        continue
      }
      await forget(ctx, row)
      await refuse(ctx, row, 'removed')
    }
  }

  async function unseat(ctx, id, device) {
    const { memberId: by, role } = await author(ctx)
    if (device?.memberId !== by) {
      const targetRole = device?.memberId
        ? (await getMember(ctx.view, device.memberId))?.role
        : null
      must(can(role, REMOVE) && (!targetRole || outranks(role, targetRole)), 'remove')
    }
    const mayRemove = can(role, REMOVE)
    if (device?.key) await recordRemoval(ctx, keyId(device.key), by, { spent: mayRemove })
    if (device) {
      await evictDevice(ctx, id)
      if (device.key) await withdrawMatching(ctx, (row) => hasKey(chainOf(row), device.key))
      if (mayRemove) await shut(ctx)
    } else {
      await clearSeat(ctx, id)
      await withdraw(ctx, await rowOf(ctx.view, requests, id))
    }
  }

  add('add-writer', async (op, ctx) => {
    if (!isKey(op.master) || !isKey(op.writer) || !ctx.key || !b4a.equals(op.writer, ctx.key)) {
      return
    }
    const signed = Identity.verify(op.proof, admission(ctx.dbKey, op.writer, ctx.key), op.master)
    if (!signed) return
    must(await stands(ctx.view, Identity.chain(op.proof)), 'removed')
    const { genesis } = ctx.host
    const memberId = keyId(op.master)
    const ts = op.ts || 0
    const known = await getMember(ctx.view, memberId)
    const made = genesis ? [] : await promised(ctx.view, op.master)
    const mine = made.find((row) => b4a.equals(row.key, signed.device))
    must(genesis || can(known?.role, INVITE) || (known ? mine : made[0]), 'invite')
    must(
      (!op.memberId || op.memberId === memberId) &&
        !(await boundElsewhere(ctx.view, op.writer, memberId)),
      'member'
    )
    const role = known ? known.role : made[0]?.role
    if (role && !known) await addMember(ctx, memberId, op.writer, role, ts)
    if (genesis || can(role, WRITE)) await seatWriter(ctx, op.writer)
    await seat(ctx, op.writer, memberId, ts, signed.device, linkOf(mine?.proof), op.proof)
  })

  add('del-writer', async (op, ctx) => {
    if (!isKey(op.writer)) return
    const id = keyId(op.writer)
    await unseat(ctx, id, await getDevice(ctx.view, id))
  })

  add('revoke', async (op, ctx) => {
    let chain = null
    if (ctx.key) {
      const device = await getDevice(ctx.view, writerIdOf(ctx))
      if (device?.memberId && device.key) {
        chain = seatChain(device)
      } else {
        const proofChain = Identity.chain(op.proof)
        if (
          Identity.verify(op.proof, admission(ctx.dbKey, ctx.key, ctx.key), proofChain[0]) &&
          (await getMember(ctx.view, keyId(proofChain[0])))
        ) {
          chain = proofChain
        }
      }
    }
    must(chain, 'device')
    must(await stands(ctx.view, chain), 'removed')
    const memberId = keyId(chain[0])
    const id = toldId(memberId)
    const told = await rowOf(ctx.view, removals, id)
    const before = keysOf(told?.removed)
    const added = keysOf(op.removed).filter((key) => !hasKey(before, key))
    const removed = [...before, ...added]
    const mine = (await memberDevices(ctx.view, memberId)).filter((d) => d.key)
    const own = chain[chain.length - 1]
    must(
      mine.some((d) => b4a.equals(d.key, own)) || hasKey(keysOf(op.standing), own),
      'revoke',
      'a device tells itself standing'
    )
    must(
      added.length <= MAX_REMOVED || ctx.host.genesis,
      'revoke',
      `at most ${MAX_REMOVED} new device keys removed per telling`
    )
    let uncovered = false
    for (const key of told?.spent ? added : removed) {
      if (!(await rowOf(ctx.view, removals, keyId(key)))?.spent) uncovered = true
    }
    const spends = uncovered && can(await roleOf(ctx), REMOVE)
    await ctx.view.insert(removals, {
      id,
      index: 0,
      by: memberId,
      removed: b4a.concat(removed),
      standing: b4a.concat(keysOf(op.standing)),
      spent: spends || !uncovered
    })
    if (added.length && !ctx.host.genesis) await owe(ctx.view)
    for (const device of mine) {
      if (!(await stands(ctx.view, seatChain(device)))) await evictDevice(ctx, device.id)
    }
    await withdrawMatching(ctx, async (row) => !(await requestStands(ctx.view, row)))
    if (spends) await shut(ctx)
  })

  add('add-member', async (op, ctx) => {
    if (!isKey(op.key) || (await getMember(ctx.view, op.id))) return
    must(ctx.host.genesis && hid.isValid(op.id), 'member')
    await save(ctx, 'put', 'members', op)
  })

  add('set-member', async (op, ctx) => {
    const existing = await getMember(ctx.view, op.id)
    if (!existing) return
    const { memberId, role } = await author(ctx)
    const isSelf = op.id === memberId
    const ranks = Boolean(op.role) && op.role !== existing.role
    if (!isSelf && !ranks) return
    must(
      !isSelf || can(existing.role, WRITE) || !((since?.routes[`@${ns}/ask-key`] ?? 0) > ctx.stamp),
      'route',
      'a reader writes her row in a room at a newer version'
    )
    let next
    if (!isSelf) {
      next = { ...existing }
    } else if (can(existing.role, WRITE)) {
      next = { ...op }
    } else {
      next = {
        ...existing,
        ...('name' in op && { name: op.name }),
        ...('avatar' in op && { avatar: op.avatar })
      }
    }
    Object.assign(next, {
      key: existing.key,
      role: existing.role,
      createdAt: existing.createdAt,
      updatedAt: op.updatedAt || existing.updatedAt
    })

    let ranked = false
    if (ranks) {
      if (!isRank(op.role)) throw CeroError.INVALID(`'${op.role}' is not a role`)
      if (existing.role === OWNER && (await orphans(ctx.view, op.id))) {
        throw CeroError.INVALID(
          'the last owner cannot be demoted: make another member an owner first'
        )
      }
      next.role = op.role
      ranked = can(role, ASSIGN) && grants(role, op.role) && outranks(role, existing.role)
    }
    const row = await save(ctx, 'set', 'members', next, {
      stored: existing,
      rule: ranks ? 'assign' : null,
      ranked
    })
    const writes = can(row.role, WRITE)
    if (can(existing.role, WRITE) === writes) return
    const seats = (await memberDevices(ctx.view, row.id)).map((d) => hid.decode(d.id))
    if (writes) {
      for (const key of seats) await seatWriter(ctx, key)
    } else {
      const writers = row.key ? [row.key, ...seats] : seats
      for (const key of writers) await ctx.host.removeWriter(key)
    }
  })

  add('del-member', async (op, ctx) => {
    const existing = await getMember(ctx.view, op.id)
    if (!existing) {
      if ((await rowOf(ctx.view, removals, leftId(op.id))) && can(await roleOf(ctx), REMOVE)) {
        await shut(ctx)
      }
      return
    }
    const { memberId: by, role } = await author(ctx)
    const leaving = op.id === by
    if (existing.role === OWNER && (await orphans(ctx.view, op.id))) {
      throw CeroError.INVALID(
        `the last owner cannot ${leaving ? 'leave' : 'be removed'}: make another member an owner first`
      )
    }
    await hooked(
      pick('del', ctx),
      {
        op: 'del',
        name: 'members',
        id: op.id,
        existing,
        ...(leaving ? {} : { ranked: can(role, REMOVE) && outranks(role, existing.role) })
      },
      ctx,
      async () => {
        if (existing.key) await ctx.host.removeWriter(existing.key)
        for (const device of await memberDevices(ctx.view, op.id)) {
          await evictDevice(ctx, device.id, false)
        }
        for (const row of await promised(ctx.view, hid.decode(op.id))) await withdraw(ctx, row)
        await deleteRow(ctx.view, membersCol, op.id)
      },
      leaving ? undefined : { rule: 'remove' }
    )
    await recordRemoval(ctx, leaving ? leftId(op.id) : op.id, by)
    if (!leaving) await shut(ctx)
  })

  add('rotate-key', async (op, ctx) => {
    const decoded = tryDecode(wraps, op.wrapped)
    if (!decoded || !isKey(op.commit) || !isStamp(op.stamp)) return
    const role = await roleOf(ctx)
    const aside = !can(role, REMOVE)
    must(
      !aside || (can(role, WRITE) && (await hasSince(ctx.view, 'epoch', 'aside'))),
      'rotate',
      'rotate requires the remove permission'
    )
    const taken = (await allRows(ctx.view, epochsCol)).find((r) => r.stamp === op.stamp)
    if (taken && (aside || !taken.aside)) return
    if (taken) await ctx.view.delete(epochsCol, { epoch: taken.epoch })
    const row = {
      epoch: await bump(ctx.view, EPOCHS),
      stamp: op.stamp,
      wrapped: op.wrapped,
      createdAt: op.createdAt || 0,
      commit: op.commit,
      aside
    }
    await ctx.view.insert(epochsCol, row)
    if (!aside) {
      let seats = null
      let outsider = false
      for (const { id } of decoded) {
        if ((await getDevice(ctx.view, id)) || (await rowOf(ctx.view, requests, id))?.promised) {
          continue
        }
        if (!seats) {
          seats = new Set()
          for (const { keys } of await allRows(ctx.view, invites)) {
            for (const key of keysOf(keys)) seats.add(keyId(key))
          }
        }
        if (!seats.has(id)) {
          outsider = true
          break
        }
      }
      await owe(ctx.view, outsider ? 1 : 0)
    }
    ctx.touched?.push(EPOCHS)
    ctx.epochs?.push(row)
  })

  add('del-device', async (op, ctx) => {
    const device = await getDevice(ctx.view, op.id)
    if (device) await unseat(ctx, op.id, device)
  })

  const bind = async (ctx) => {
    const { memberId } = await author(ctx)
    must(memberId, 'member')
    return memberId
  }
  const selfOnly = (op, ctx) => must(ctx.key && op.id === writerIdOf(ctx), 'device')

  const saveSelfDevice = async (verb, op, ctx, existing, extra) => {
    selfOnly(op, ctx)
    await save(ctx, verb, 'devices', {
      ...op,
      memberId: await bind(ctx),
      key: existing?.key,
      chain: existing?.chain,
      ...extra
    })
  }
  add('add-device', async (op, ctx) =>
    saveSelfDevice('put', op, ctx, await getDevice(ctx.view, op.id))
  )
  add('set-device', async (op, ctx) => {
    const existing = await getDevice(ctx.view, op.id)
    const ts = op.updatedAt || 0
    const writerId = writerIdOf(ctx)
    if (writerId && existing && op.id !== writerId) {
      const by = await getDevice(ctx.view, writerId)
      must(by?.memberId && by.memberId === existing.memberId, 'device')
      must(!existing.key || (await stands(ctx.view, seatChain(existing))), 'removed')
      return save(ctx, 'set', 'devices', { ...existing, name: op.name, updatedAt: ts })
    }
    await saveSelfDevice('set', op, ctx, existing, {
      createdAt: existing?.createdAt || op.createdAt || ts,
      updatedAt: ts
    })
  })

  add('ask-key', async (op, ctx) => {
    selfOnly(op, ctx)
    if (!isKey(op.reply)) return
    await bind(ctx)
    ctx.touched?.push(ASKS)
    await ctx.view.insert(asks, { id: op.id, reply: op.reply })
  })
  add('del-owed', async (op, ctx) => {
    selfOnly(op, ctx)
    ctx.touched?.push(ASKS)
    await ctx.view.delete(asks, op)
  })

  add('add-pass', async (op, ctx) => {
    const { who, existing } = await load(ctx, PASSES, op.id)
    must(op.pass.byteLength <= MAX_PASS && !existing, 'pass')
    ctx.touched?.push(PASSES)
    await ctx.view.insert(passes, { ...op, by: who.memberId })
  })
  add('del-pass', async (op, ctx) => {
    const row = await rowOf(ctx.view, passes, op.id)
    if (!row) return
    const { memberId, role } = await author(ctx)
    must(memberId && (memberId === row.to || memberId === row.by || can(role, REMOVE)), 'pass')
    ctx.touched?.push(PASSES)
    await deleteRow(ctx.view, passes, op.id)
  })

  const named = ({ keys, to, secret, confirm, reuse }) =>
    !keys?.byteLength || (to && secret && !confirm && !reuse && keys.byteLength <= MAX_PASS)

  add('add-invite', async (op, ctx) => {
    const { who, stored, existing } = await load(ctx, 'invites', op.id)
    must(!existing && grants(who.role, op.role) && named(op), 'invite')
    await save(ctx, 'put', 'invites', op, { stored, who })
  })
  add('set-invite', async (op, ctx) => {
    const role = await roleOf(ctx)
    const existing = await rowOf(ctx.view, invites, op.id)
    if (!existing) return
    const next = { ...existing, ...op }
    must(can(role, REMOVE) && grants(role, next.role) && named(next), 'invite')
    await save(ctx, 'set', 'invites', next, { stored: existing })
  })
  add('del-invite', async (op, ctx) => {
    const role = await roleOf(ctx)
    const existing = await rowOf(ctx.view, invites, op.id)
    if (existing) {
      must(can(role, REMOVE) && grants(role, existing.role), 'invite')
      return spend(ctx, existing, 'revoked')
    }
    const record = await rowOf(ctx.view, spent, op.id)
    if (!record) return
    must(can(role, REMOVE), 'invite')
    if (record.expiresAt && record.expiresAt <= (ctx.ts || 0)) {
      await deleteRow(ctx.view, spent, op.id)
    }
  })

  const requestRow = (invite, identity, deviceKey, writer, reply, ts) => ({
    id: keyId(writer),
    identity,
    key: deviceKey,
    invite: invite.id,
    role: invite.role,
    status: ASKING,
    reply,
    expiresAt: invite.expiresAt || 0,
    createdAt: ts
  })

  async function admit(
    ctx,
    { invite, identity, memberId, key: deviceKey, writer, reply, role, ts, proof, link = false }
  ) {
    memberId ??= keyId(identity)
    identity ??= hid.decode(memberId)
    must(!(await boundElsewhere(ctx.view, writer, memberId)), 'member')
    let member = (await getMember(ctx.view, memberId)) ?? null
    if (!member && !link && !invite.secret) {
      member = await addMember(ctx, memberId, writer, role, ts)
    }
    let extra = null
    if (invite.secret) {
      const accepted = !!invite.confirm && (await hasSince(ctx.view, 'request', 'accepted'))
      extra = { promised: true, proof, ...(accepted && { accepted }) }
    } else {
      if (can(member.role, WRITE)) await seatWriter(ctx, writer)
      await seat(ctx, writer, memberId, ts, deviceKey, link ? proof : null, proof)
    }
    await save(ctx, 'put', 'requests', {
      ...requestRow(invite, identity, deviceKey, writer, reply, ts),
      role: link ? member.role : role,
      status: STATUS.ADMITTED,
      ...extra
    })
    if (!invite.reuse) await spend(ctx, invite, 'spent')
  }

  const turnAway = (ctx, id, join, invite, reason, last, identity = null) =>
    refuse(
      ctx,
      { id, reply: join.reply, expiresAt: invite.expiresAt || 0, invite: invite.id, identity },
      reason,
      last
    )

  add('join', async (op, ctx) => {
    let pair = db._room
    if (op.invite) {
      const id = b4a.toHex(op.invite)
      const row = (await rowOf(ctx.view, invites, id)) ?? (await rowOf(ctx.view, spent, id))
      pair = row?.secret ? keyPair(row.secret) : null
    }
    let join = null
    if (pair && op.box?.byteLength) {
      try {
        const plain = crypto.decrypt(op.box, pair)
        const decoded = plain && c.decode(Join, plain)
        if (decoded && (!op.invite || b4a.equals(decoded.invite, op.invite))) join = decoded
      } catch {}
    }
    if (!join || !ctx.key || !Invite.proven(join.invite, ctx.key, join.signature)) return
    const signed = Identity.verify(join.proof, joining(ctx.dbKey, join.invite, ctx.key, join.reply))
    if (!signed) return
    const id = writerIdOf(ctx)
    const inviteId = b4a.toHex(join.invite)
    const invite = await rowOf(ctx.view, invites, inviteId)
    const record = invite ?? (await rowOf(ctx.view, spent, inviteId))
    if (record?.secret && !op.invite) return
    if (!invite) {
      if (!record) return
      const last = await hasSince(ctx.view, 'invite', 'secret')
      return turnAway(ctx, id, join, record, record.reason, last)
    }
    const ts = join.ts || 0
    const memberId = keyId(signed.identity)
    const known = await getMember(ctx.view, memberId)
    const removal = known ? null : await rowOf(ctx.view, removals, memberId)
    if (
      (removal && (invite.index ?? 0) <= removal.index) ||
      !(await stands(ctx.view, Identity.chain(join.proof)))
    ) {
      const last = await hasSince(ctx.view, 'refusal', 'identity')
      return turnAway(ctx, id, join, invite, 'removed', last, last ? signed.identity : null)
    }
    if (invite.to && invite.to !== memberId) {
      return turnAway(ctx, id, join, invite, 'denied', true, signed.identity)
    }
    await deleteRow(ctx.view, refusals, id)
    const gone = known ? null : await rowOf(ctx.view, removals, leftId(memberId))
    if ((invite.confirm || (gone && (invite.index ?? 0) <= gone.index)) && !known) {
      if ((await rowOf(ctx.view, requests, id))?.promised) await owe(ctx.view)
      return save(ctx, 'put', 'requests', {
        ...requestRow(invite, signed.identity, signed.device, ctx.key, join.reply, ts),
        proof: join.proof
      })
    }
    await admit(ctx, {
      invite,
      identity: signed.identity,
      key: signed.device,
      writer: ctx.key,
      reply: join.reply,
      role: invite.role,
      ts,
      proof: join.proof
    })
  })

  add('accept', async (op, ctx) => {
    const waiting = await rowOf(ctx.view, requests, op.id)
    if (!waiting || waiting.status === STATUS.ADMITTED) return
    const live = await rowOf(ctx.view, invites, waiting.invite)
    const invite =
      live && (await hasSince(ctx.view, 'request', 'accepted')) ? { ...live, confirm: true } : live
    const { memberId, role: authorRole } = await author(ctx)
    const role = op.role || invite?.role
    must(
      invite && can(authorRole, INVITE) && grants(authorRole, role) && grants(invite.role, role),
      'invite'
    )
    const { identity, key: deviceKey, reply, proof, createdAt: ts = 0 } = waiting
    must(await requestStands(ctx.view, waiting), 'removed')
    const writer = hid.decode(op.id)
    if (op.proof) {
      const linked = Identity.verify(op.proof, null, hid.decode(memberId))
      must(linked && b4a.equals(linked.device, deviceKey), 'device')
      must(await stands(ctx.view, Identity.chain(op.proof)), 'removed')
      return admit(ctx, {
        invite,
        memberId,
        key: deviceKey,
        proof: op.proof,
        writer,
        reply,
        ts,
        link: true
      })
    }
    await admit(ctx, { invite, identity, key: deviceKey, writer, reply, role, ts, proof })
  })

  add('deny', async (op, ctx) => {
    const row = await rowOf(ctx.view, requests, op.id)
    if (!row || (row.status === STATUS.ADMITTED && !row.promised)) return
    const [permission, rule] = row.promised ? [REMOVE, 'remove'] : [INVITE, 'invite']
    must(can(await roleOf(ctx), permission), rule)
    if (row.promised && (await sat(ctx.view, row))) return drop(ctx, 'requests', row.id)
    await forget(ctx, row)
    await refuse(ctx, row, op.reason || '')
  })

  add('cancel-join', async (op, ctx) => {
    selfOnly(op, ctx)
    const row = await rowOf(ctx.view, requests, op.id)
    if (row && row.status === ASKING) await drop(ctx, 'requests', row.id)
  })

  const joinsOnly = () => must(false, 'request')
  add('add-request', joinsOnly)
  add('set-request', joinsOnly)

  add('del-request', async (op, ctx) => {
    const role = await roleOf(ctx)
    must(can(role, INVITE), 'invite')
    const row = await rowOf(ctx.view, requests, op.id)
    if (!row) return
    const open = row.promised && !(await sat(ctx.view, row))
    must(!open || can(role, REMOVE) || !(await requestStands(ctx.view, row)), 'remove')
    await drop(ctx, 'requests', op.id)
    if (open) await owe(ctx.view)
  })

  add('del-refusal', async (op, ctx) => {
    must(can(await roleOf(ctx), INVITE), 'invite')
    await deleteRow(ctx.view, refusals, op.id)
  })

  return { author, roleOf, stands }
}
