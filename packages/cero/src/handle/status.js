import b4a from 'b4a'
import { CeroError } from '@cero-base/core/errors'

export const status = {
  // the app going to the background and back: networking, storage and the radio together
  /** @private */
  async _suspend() {
    await this._lifecycle().suspend()
    this.emit('status')
  },

  /** @private */
  async _resume() {
    // back before a write was handed off: the network never went down
    this._letGo?.()
    await this._lifecycle().resume()
    this.emit('status')
  },

  /** @private */
  _lifecycle() {
    if (!this._sus) {
      throw CeroError.INVALID(
        "suspend and resume are the app's, on me: a handle uses cero.activate"
      )
    }
    return this._sus
  },

  /** @private */
  async _status() {
    const { data: member } = await this.store.get('members', this.identity.id)
    const { current, seqs } = this.store.keyring
    const data = {
      role: member?.role ?? null,
      writable: this.store.writable,
      epoch: (current && seqs.get(current)) || 0,
      suspended: this.root._sus.suspended,
      behind: this.store.behind || 0,
      version: await this.store.dispatcher.version(this.store.view),
      nearby: this.root._bluetooth?.state ?? null,
      owed: await this.store.owed()
    }
    if (this.parent) data.topic = b4a.toHex(this.store.discoveryKey)
    return { data }
  },

  /** @private */
  _onStatus(fn) {
    const sources = [
      [this, 'status'],
      [this.store, 'update'],
      [this.store, 'writable'],
      [this.store, 'unwritable'],
      [this.store, 'behind']
    ]
    if (this.parent) sources.push([this.root, 'status'], [this.root.store, 'behind'])
    for (const [emitter, event] of sources) emitter.on(event, fn)
    const off = this._onRadio(fn)
    return () => {
      for (const [emitter, event] of sources) emitter.off(event, fn)
      off()
    }
  },

  /** @private */
  async _nearby(on, opts) {
    return this.root._bluetooth.set(on, opts)
  },

  // what a Bluetooth peer hears: the profile's name and whether this device is a phone
  /** @private */
  async _tell() {
    const profile = this.store.refs.profile ? (await this.store.get('profile')).data : null
    const { data: device } = await this.store.get('devices', this.device.id)
    this._bluetooth.tell({ name: profile?.name ?? null, isMobile: device?.isMobile === true })
  },

  // one row a person: two of their devices in range link twice
  /** @private */
  async _peers() {
    const peers = this._bluetooth ? [...this._bluetooth.peers.keys()] : []
    const data = []
    for (const hex of peers) {
      const peer = this._bluetooth.told(hex)
      if (peer) data.push({ ...peer, name: peer.name ?? (await this._nameOf(peer.id)) })
    }
    return { data, total: data.length, size: data.length }
  },

  // a peer's name as its member row shows it in a handle open here; a stranger has none
  /** @private */
  async _nameOf(id) {
    for (const room of this.children) {
      const { data } = await room.store.get('members', id)
      if (data?.name) return data.name
    }
    return null
  },

  /** @private */
  _onRadio(fn) {
    const bt = this.root._bluetooth
    if (!bt) return () => {}
    bt.on('update', fn)
    return () => bt.off('update', fn)
  },

  /** @private */
  async _sleep() {
    this._turns.pause()
    if (this.closing || this.closed) return
    await this._bluetooth?.suspend().catch(this._onerror)
    await this.network.suspend().catch(this._onerror)
    await this.store.store.suspend().catch(this._onerror)
  },

  /** @private */
  async _wake() {
    if (this.closed) return
    await this.store.store.resume().catch(this._onerror)
    // a close takes its storage back and nothing else: the network stays down
    if (this.closing) return
    await this.network.resume().catch(this._onerror)
    await this._bluetooth?.resume().catch(this._onerror)
    this._turns.resume()
  }
}

// resolves once a connected peer holds every block this device wrote to each handle's database,
// once no peer is left to take them, past `ms`, or once `held` hands its stop to a resume
export async function handoff(handles, ms, held) {
  const cores = handles.map((h) => h.store?.bee?.local).filter((core) => core && !out(core))
  if (cores.length === 0) return
  await new Promise((resolve) => {
    const check = () => cores.every(out) && done()
    const done = () => {
      clearTimeout(timer)
      for (const core of cores) for (const name of HANDED) core.off(name, check)
      held(null)
      resolve()
    }
    const timer = setTimeout(done, ms)
    for (const core of cores) for (const name of HANDED) core.on(name, check)
    held(done)
  })
}

// what may settle a handoff: a peer holding more, a peer gone, the writer closed
const HANDED = ['remote-contiguous-length', 'peer-remove', 'close']

// a write is out once a peer holds all of it, or there is no peer to take it
function out(core) {
  return !!core.closing || core.peers.length === 0 || core.remoteContiguousLength >= core.length
}
