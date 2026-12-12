import c from 'compact-encoding'
import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import crypto from 'hypercore-crypto'
import { Identity, Mailbox, CeroError } from '@cero-base/core'
import { MAIL_PROOF } from './constants.js'

function seal(identity, to, value) {
  const id = crypto.randomBytes(16)
  const data = c.encode(c.any, value)
  return c.encode(c.any, { id, data, proof: identity.sign(signed(to, id, data)) })
}

function unseal(to, bytes) {
  try {
    const { id, data, proof } = c.decode(c.any, bytes)
    const who = id?.byteLength === 16 && Identity.verify(proof, signed(to, id, data))
    if (!who) return null
    const from = hid.encode(who.identity)
    const device = hid.encode(who.device)
    return { value: c.decode(c.any, data), id: b4a.toHex(id), from, device }
  } catch {
    return null
  }
}

function signed(to, id, data) {
  return b4a.concat([MAIL_PROOF, to, id, data])
}

class Mail {
  constructor(mailbox) {
    this.mailbox = mailbox
  }

  static getAddress(secret) {
    return hid.encode(Mailbox.getAddress(secret))
  }

  async send(identity, address, value, { keep = true } = {}) {
    let to
    try {
      to = hid.decode(address)
    } catch {
      throw CeroError.INVALID(`'${address}' is not an address`)
    }
    return this.mailbox.send(to, seal(identity, to, value), { keep })
  }

  inbox(secret, fn, { keep = true } = {}) {
    const to = Mailbox.getAddress(secret)
    const read = async (bytes) => {
      const message = unseal(to, bytes)
      if (!message) return false
      const { value, ...meta } = message
      await fn(value, meta)
    }
    const box = this.mailbox.receive(secret, read, { keep })
    return () => box.close()
  }
}

export { Mail, seal, unseal }
