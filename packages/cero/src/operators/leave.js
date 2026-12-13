import { CeroError } from '@cero-base/core/errors'
import { Tasks } from '../lib/tasks.js'
import { STATUS, ENDED_KEPT } from '../lib/constants.js'
import { get, set, del } from './crud.js'

/**
 * @typedef {import('../lib/types.js').Context} Context
 */

const leaving = Tasks.define(async function leave(ctx) {
  const { me } = ctx.entry
  if (ctx === me) return removeDevice(ctx)
  const { data: listed } = await get(me.handles, ctx.id)
  const old = listed?.status === STATUS.LEAVING && listed.updatedAt < Date.now() - ENDED_KEPT
  await removeYou(ctx)
  if (!old && !(await alone(ctx))) await ctx.database.waitHeld()
  // A fresh invite can reopen this id as soon as its handle disappears.
  await ctx.close({ all: true })
  if (old) await del(me.local['handle-keypairs'], ctx.id)
  await del(me.handles, ctx.id)
})

async function alone(ctx) {
  const you = ctx.identity.id
  const seated = (await get(ctx.devices)).data.some((device) => device.memberId !== you)
  const promised = (await get(ctx.requests)).data.some((request) => request.promised)
  const offered = (invite) => invite.keys && !(invite.expiresAt && invite.expiresAt <= Date.now())
  return !seated && !promised && !(await get(ctx.invites)).data.some(offered)
}

async function removeDevice(me) {
  const { data: devices } = await get(me.devices)
  const mine = devices.find((device) => device.id === me.device.id)
  if (mine && devices.length === 1) throw CeroError.INVALID('last device')
  if (mine) await del(me.devices, mine.id)
  return me.database.waitHeld()
}

const removing = new WeakMap()

function removeYou(ctx) {
  const remove = async () => {
    const you = ctx.identity.id
    const { handles } = ctx.entry.me
    const began = (await get(handles, ctx.id)).data?.status === STATUS.LEAVING
    if (!began) await set(handles, { id: ctx.id, status: STATUS.LEAVING })
    const { status } = (await ctx.database.getMember(you)) ?? {}
    if (status !== 'removed' && status !== 'left') await del(ctx.members, you)
  }
  const running = removing.get(ctx) ?? remove().finally(() => removing.delete(ctx))
  removing.set(ctx, running)
  return running
}

// A copied descriptor or a row from me.devices cannot authorize a local erase.
export const owners = new WeakMap()

export async function erase(ctx, id) {
  if (ctx !== ctx.entry.me || ctx.device.id !== id || ctx.closing) {
    throw CeroError.INVALID('wrong device')
  }
  await leaving(ctx)
  await ctx.close({ all: true })
  return ctx.device.remove()
}

/**
 * Quit a handle for good: its status becomes `cero.STATUS.LEAVING` until the leave is recorded.
 *
 * @param {Context} ctx
 * @returns {Promise<void>}
 */
export async function leave(ctx) {
  const { me } = ctx.entry
  if (ctx === me) throw CeroError.INVALID('leave takes a handle')
  const you = ctx.identity.id
  const { data: members } = await get(ctx.members)
  const others = members.filter((member) => member.id !== you)
  const owner = members.some((member) => member.id === you && member.role === 'owner')
  const owned = others.some((member) => member.role === 'owner')
  if (owner && others.length && !owned) {
    throw CeroError.INVALID('the last owner cannot leave', 'last-owner')
  }
  await leaving.start(ctx)
  await removeYou(ctx)
}
