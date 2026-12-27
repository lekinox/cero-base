import sodium from 'sodium-native'
import z32 from 'z32'
import { cero } from '@cero-base/cero'

const PREFIX = 'device-'
const LIMIT = 60000

export class Devices {
  constructor({ home, keys, limit = LIMIT }) {
    this.home = home
    this.keys = keys
    this.limit = limit
  }

  owns(code) {
    return code.startsWith(PREFIX)
  }

  async list() {
    const { me } = this.home
    const { data } = await cero.get(me.devices)
    return data.map(({ id, name }) => ({ id, name: name || 'Device', here: id === me.device.id }))
  }

  async remove(id) {
    await cero.del(this.home.me.devices, id)
  }

  async invite() {
    return PREFIX + (await cero.invite(this.home.me))
  }

  requests(onrequest) {
    const { ASKING } = cero.STATUS
    const stream = cero.watch(this.home.me.requests, { status: ASKING })
    stream.on('data', ({ data }) => data.forEach(onrequest))
    return () => stream.destroy()
  }

  decline(request) {
    return cero.decline(this.home.me, request)
  }

  async accept(request) {
    const { me } = this.home
    const before = new Set((await this.list()).map(({ id }) => id))
    await cero.accept(me, request)
    const row = await this.row(({ id, box }) => box && !before.has(id))
    const sealed = this.keys.key ? seal(this.keys.pack(), z32.decode(row.box)) : ''
    await cero.put(me.handovers, { id: row.id, sealed })
  }

  async link(code, onpairing) {
    const invite = code.slice(PREFIX.length)
    this.home.me = await cero.switch(this.home.me, { invite, onpairing })
    const { me } = this.home
    const box = keyPair()
    const { id } = me.device
    try {
      await cero.put(me.handovers, { id, box: z32.encode(box.publicKey) })
      const { sealed } = await this.row((row) => row.id === id && !row.box)
      if (sealed) this.keys.unpack(open(sealed, box))
    } finally {
      sodium.sodium_memzero(box.secretKey)
      await cero.del(me.handovers, id).catch(noop)
    }
    await this.home.named()
  }

  row(matches) {
    const stream = cero.watch(this.home.me.handovers)
    return new Promise((resolve, reject) => {
      const late = () =>
        reject(new Error('Your other device stopped answering. Add this one again'))
      const timer = setTimeout(late, this.limit)
      stream.on('data', ({ data }) => {
        const row = data.find(matches)
        if (!row) return
        clearTimeout(timer)
        resolve(row)
      })
    }).finally(() => stream.destroy())
  }
}

function keyPair() {
  const publicKey = Buffer.alloc(sodium.crypto_box_PUBLICKEYBYTES)
  const secretKey = sodium.sodium_malloc(sodium.crypto_box_SECRETKEYBYTES)
  sodium.crypto_box_keypair(publicKey, secretKey)
  return { publicKey, secretKey }
}

function seal(bytes, publicKey) {
  const sealed = Buffer.alloc(bytes.byteLength + sodium.crypto_box_SEALBYTES)
  sodium.crypto_box_seal(sealed, bytes, publicKey)
  return z32.encode(sealed)
}

function open(sealed, { publicKey, secretKey }) {
  const bytes = z32.decode(sealed)
  const plain = Buffer.alloc(bytes.byteLength - sodium.crypto_box_SEALBYTES)
  if (!sodium.crypto_box_seal_open(plain, bytes, publicKey, secretKey)) {
    throw new Error('Your key did not arrive in one piece. Add this device again')
  }
  return plain
}

function noop() {}
