import b4a from 'b4a'
import c from 'compact-encoding'
import hid from 'hypercore-id-encoding'
import Protomux from 'protomux'
import { Identity } from '@cero-base/core'
import { page } from './rows.js'
import { subscribe } from '@cero-base/core/utils'
import { DEVICE_PROOF, NEARBY_PROTOCOL } from './constants.js'

class Nearby {
  constructor(me) {
    this.me = me
    this.refs = { nearby: { kind: 'collection', fields: ['id', 'device', 'name', 'isMobile'] } }
    this._info = null
    this._heard = new Map()
    this._links = new Map()
    this._senders = new Set()
    const report = (err) => !me.closing && me.onerror(err)
    const tell = () => me.opening.then(() => this._tell()).catch(report)
    me.device.on('link', (conn) => this._attach(conn) ?? tell())
    for (const conn of me.device.links) this._attach(conn)
    if (me.device.links.size) tell()
    me.database.onUpdate('profile', tell)
  }

  async get(name, query) {
    const data = []
    for (const link of this.me.device.bluetooth?.peers.keys() ?? []) {
      const peer = told(this._heard.get(link), b4a.from(link, 'hex'))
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
    this._info = { id: identity.id, proof, name, isMobile }
    for (const send of this._senders) send()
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

function told(info, key) {
  try {
    const proof = b4a.from(info.proof, 'hex')
    if (!Identity.verify(proof, b4a.concat([DEVICE_PROOF, key]), hid.decode(info.id))) return null
    const name = typeof info.name === 'string' ? info.name : null
    return { id: info.id, device: hid.encode(key), name, isMobile: info.isMobile === true }
  } catch {
    return null
  }
}

export { Nearby }
