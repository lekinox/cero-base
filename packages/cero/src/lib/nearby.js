import b4a from 'b4a'
import c from 'compact-encoding'
import hid from 'hypercore-id-encoding'
import Protomux from 'protomux'
import { Identity, Invite } from '@cero-base/core'
import { page } from './rows.js'
import { subscribe } from '@cero-base/core/utils'
import { DEVICE_PROOF, NEARBY_PROTOCOL } from './constants.js'
import { get, put } from '../operators/crud.js'

const SHOWN = 16

class Nearby {
  constructor(me) {
    this.me = me
    this.refs = { nearby: { kind: 'collection', fields: ['id', 'device', 'name', 'isMobile'] } }
    this._info = null
    this._heard = new Map()
    this._links = new Map()
    this._senders = new Set()
    this._offers = new Map()
    const report = (err) => !me.closing && me.onerror(err)
    const tell = (this._retell = () => me.opening.then(() => this._tell()).catch(report))
    this._loading = me.opening.then(() => this._load()).catch(report)
    me.device.on('link', (conn) => this._attach(conn) ?? tell())
    for (const conn of me.device.links) this._attach(conn)
    if (me.device.links.size) tell()
    me.database.onUpdate('profile', tell)
  }

  async _load() {
    const { data } = await get(this.me.local.offers)
    for (const { id, invite } of data) this._offers.set(id, invite)
  }

  // Show a handle's invite to the devices nearby, in place of the one shown for it before.
  async offer(ctx, invite) {
    await this._loading
    this._offers.set(ctx.id, invite)
    await put(this.me.local.offers, { id: ctx.id, invite })
    this._retell()
  }

  // A handle shown nearby tells the devices linked as it opens and closes, and as its invites change.
  track(ctx) {
    const tell = () => this._offers.has(ctx.id) && this._retell()
    const off = ctx.database.onUpdate('invites', tell)
    tell()
    return () => off() && tell()
  }

  async get(name, query) {
    const data = []
    const { device } = this.me
    for (const link of device.bluetooth?.peers.keys() ?? []) {
      const peer = told(this._heard.get(link), b4a.from(link, 'hex'), device.spec.handles)
      if (peer) data.push({ ...peer, name: peer.name ?? (await this._named(peer.id)) })
    }
    return page(data, query)
  }

  watch(name, query) {
    const { device } = this.me
    const watch = (fn) => device.on('nearby', fn) && (() => device.off('nearby', fn))
    return subscribe({ get: () => this.get(name, query), watch })
  }

  async _tell() {
    const { identity, device, database, profile, devices } = this.me
    const proof = b4a.toHex(identity.sign(b4a.concat([DEVICE_PROOF, device.keyPair.publicKey])))
    const name = (profile && (await database.get(profile.name)).data?.name) ?? null
    const isMobile = (await database.get(devices.name, device.id)).data?.isMobile === true
    this._info = { id: identity.id, proof, name, isMobile, handles: await this._shown() }
    for (const send of this._senders) send()
  }

  // The handles open here whose shown invite still has its row: revoked or spent, it is shown no more.
  async _shown() {
    await this._loading
    const shown = []
    for (const [id, invite] of this._offers) {
      const ctx = this.me.shared.byId(id)
      if (!ctx || ctx.closing) continue
      if (!(await get(ctx.invites, b4a.toHex(Invite.parse(invite).id))).data) continue
      const { data } = await get(this.me.handles, id)
      shown.push({ type: ctx.type, name: data?.name ?? null, invite })
    }
    return shown.slice(-SHOWN)
  }

  async _named(id) {
    for (const ctx of this.me.shared.contexts) {
      const { data } = await ctx.database.get(ctx.members.name, id)
      if (data?.name) return data.name
    }
    return null
  }

  _attach(conn) {
    const mux = Protomux.from(conn)
    const link = b4a.toHex(conn.remotePublicKey)
    const { device } = this.me
    let message = null
    const onMessage = (info) => this._heard.set(link, info) && device.emit('nearby')
    const send = () => {
      const onClose = () => (message = null)
      const opts = { protocol: NEARBY_PROTOCOL, onclose: onClose }
      const channel = message ? null : mux.createChannel(opts)
      if (channel) message = channel.addMessage({ encoding: c.json, onmessage: onMessage })
      channel?.open()
      if (this._info) message?.send(this._info)
    }
    mux.pair({ protocol: NEARBY_PROTOCOL }, send)
    this._senders.add(send)
    this._links.set(link, conn)
    conn.on('close', () => {
      this._senders.delete(send)
      if (this._links.get(link) !== conn) return
      this._links.delete(link)
      this._heard.delete(link)
    })
  }
}

function told(info, key, types) {
  try {
    const proof = b4a.from(info.proof, 'hex')
    if (!Identity.verify(proof, b4a.concat([DEVICE_PROOF, key]), hid.decode(info.id))) return null
    const name = typeof info.name === 'string' ? info.name : null
    const handles = offered(info.handles, types)
    return { id: info.id, device: hid.encode(key), name, isMobile: info.isMobile === true, handles }
  } catch {
    return null
  }
}

// What a peer shows is checked as it is read: a live invite, to a handle of a type this app has.
function offered(list, types = {}) {
  const out = []
  for (const shown of Array.isArray(list) ? list.slice(0, SHOWN) : []) {
    try {
      const { key, expired } = Invite.parse(shown.invite)
      if (expired || typeof shown.type !== 'string' || !Object.hasOwn(types, shown.type)) continue
      const name = typeof shown.name === 'string' ? shown.name.slice(0, 128) : null
      out.push({ id: hid.encode(key), type: shown.type, name, invite: shown.invite })
    } catch {}
  }
  return out
}

export { Nearby }
