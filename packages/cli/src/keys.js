import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import c from 'compact-encoding'
import hid from 'hypercore-id-encoding'
import lib from 'hypercore-sign-lib'
import encoding from 'hypercore-sign-lib/lib/encoding.js'
import sodium from 'sodium-native'
import z32 from 'z32'

const VERSION = 1
const CHECKSUM = sodium.crypto_generichash_BYTES
const PUBLIC_KEY = sodium.crypto_sign_PUBLICKEYBYTES

export class Keys {
  constructor(dir = path.join(os.homedir(), '.pear')) {
    this.dir = dir
    this.secret = path.join(dir, 'default')
    this.public = path.join(dir, 'default.public')
  }

  get key() {
    const owned = fs.existsSync(this.secret) && fs.existsSync(this.public)
    return owned ? hid.encode(fs.readFileSync(this.public)) : null
  }

  async create(password) {
    if (fs.existsSync(this.secret) || fs.existsSync(this.public)) {
      throw new Error(`There is already a key in ${this.dir}`)
    }
    const { publicKey, secretKey } = await lib.generateKeys(secure(password))
    fs.mkdirSync(this.dir, { recursive: true })
    fs.writeFileSync(this.secret, secretKey, { flag: 'wx', mode: 0o600 })
    fs.writeFileSync(this.public, publicKey, { flag: 'wx' })
    return this.key
  }

  pack() {
    const [secret, key] = [this.secret, this.public].map((file) => fs.readFileSync(file))
    return Buffer.concat([key, secret])
  }

  unpack(bytes) {
    const [key, secret] = [bytes.subarray(0, PUBLIC_KEY), bytes.subarray(PUBLIC_KEY)]
    if (this.key === hid.encode(key)) return
    if (fs.existsSync(this.secret) || fs.existsSync(this.public)) {
      throw new Error(`This device already has another key in ${this.dir}`)
    }
    lib.getKeyInfo(secret)
    fs.mkdirSync(this.dir, { recursive: true })
    fs.writeFileSync(this.secret, secret, { flag: 'wx', mode: 0o600 })
    fs.writeFileSync(this.public, key, { flag: 'wx' })
  }

  async sign(request, password) {
    const [secret, key] = [this.secret, this.public].map((file) => fs.readFileSync(file))
    try {
      return z32.encode(await lib.sign(z32.decode(request), secret, secure(password), key))
    } catch (err) {
      throw /decryption/.test(err.message) ? wrongPassword() : err
    }
  }

  async check(password) {
    lib.free(await this.open(fs.readFileSync(this.secret), password))
  }

  async change(before, after) {
    const publicKey = fs.readFileSync(this.public)
    const old = fs.readFileSync(this.secret)
    const { params } = lib.getKeyInfo(old)
    const salt = Buffer.alloc(sodium.crypto_pwhash_scryptsalsa208sha256_SALTBYTES)
    sodium.randombytes_buf(salt)
    const payload = await this.open(old, before)
    const next = `${this.secret}.next`
    try {
      await scramble(payload, after, salt, params)
      const row = { version: VERSION, params, salt, payload, publicKey }
      const sealed = c.encode(encoding.EncryptedKey, row)
      lib.free(await this.open(sealed, after))
      fs.rmSync(next, { force: true })
      fs.writeFileSync(next, sealed, { flag: 'wx', mode: 0o600 })
      fs.renameSync(next, this.secret)
    } finally {
      lib.free(payload)
      fs.rmSync(next, { force: true })
    }
  }

  async open(bytes, password) {
    const { params, salt, payload } = lib.getKeyInfo(bytes)
    const plain = sodium.sodium_malloc(payload.byteLength)
    try {
      plain.set(payload)
      await scramble(plain, password, salt, params)
      const body = plain.subarray(0, -CHECKSUM)
      const sum = Buffer.alloc(CHECKSUM)
      sodium.crypto_generichash(sum, body)
      const intact = Buffer.compare(sum, plain.subarray(-CHECKSUM)) === 0
      if (!intact) throw wrongPassword()
      if (Buffer.compare(body.subarray(-PUBLIC_KEY), fs.readFileSync(this.public)) !== 0) {
        throw new Error(`The two key files in ${this.dir} do not belong together`)
      }
      return plain
    } catch (err) {
      lib.free(plain)
      throw err
    }
  }
}

function wrongPassword() {
  return Object.assign(new Error('Wrong password'), { code: 'WRONG_PASSWORD' })
}

async function scramble(bytes, password, salt, { ops, mem }) {
  const pad = sodium.sodium_malloc(bytes.byteLength)
  const pwd = secure(password)
  try {
    await sodium.crypto_pwhash_scryptsalsa208sha256_async(pad, pwd, salt, ops, mem)
    for (let i = 0; i < bytes.byteLength; i++) bytes[i] ^= pad[i]
  } finally {
    lib.free(pad)
    lib.free(pwd)
  }
}

function secure(password) {
  if (!password) throw new Error('A password is needed')
  const bytes = Buffer.from(password)
  const pwd = sodium.sodium_malloc(bytes.byteLength)
  pwd.set(bytes)
  bytes.fill(0)
  return pwd
}
