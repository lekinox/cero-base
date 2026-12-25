import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'

import { write } from './files.js'

const CODE = /^[a-z0-9]+$/
const SOURCE = /^pear:\/\/\d+\.\d+\.[a-z0-9]{52}$/

export class Signing {
  constructor({ config, pear }) {
    this.config = `--config=${config}`
    this.pear = pear
    this.link = null
    this.checked = new Map()
    this.unsure = false
  }

  async ready() {
    this.link = (await this.pear('multisig link', [this.config]))('final').link
  }

  info(link) {
    return appOf(this.pear, link)
  }

  fresh() {
    return this.info(this.link)
  }

  async request(source) {
    return (await this.pear('multisig request', [this.config, source]))('final').request
  }

  async verify({ source, request }, signatures = []) {
    if (!SOURCE.test(source) || ![request, ...signatures].every(isCode)) {
      throw new Error('This release is damaged')
    }
    const result = await this.pear('multisig verify', [this.config, source, request, ...signatures])
    const { dstKey, quorum } = result('final')
    if (`pear://${dstKey}` !== this.link) throw new Error('This release is for another app')
    return quorum.total
  }

  async collect(release, rows) {
    const good = []
    this.unsure = false
    for (const signature of new Set(rows.map((row) => row.signature))) {
      if (await this.adds(release, good, signature)) good.push(signature)
    }
    return good
  }

  async adds(release, good, signature) {
    const id = [release.request, ...good, signature].join()
    if (this.checked.has(id)) return this.checked.get(id)
    try {
      const total = await this.verify(release, [...good, signature])
      this.checked.set(id, total > good.length)
    } catch (err) {
      if (/invalid|damaged/i.test(err.message)) this.checked.set(id, false)
      else this.unsure = true
    }
    return !!this.checked.get(id)
  }

  async publish(release, signatures, quorum) {
    await this.fresh()
    if ((await this.verify(release, signatures)) < quorum) throw new Error('Signatures are missing')
    const { source, request } = release
    await this.pear('multisig commit', [this.config, source, request, ...signatures])
  }
}

export async function appOf(pear, link) {
  const info = (await pear('info', [link]))('info')
  return info && { ...info, targets: (info.targets || []).map((target) => target.platform) }
}

export async function linkOf(pear, multisig) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cero-'))
  const config = path.join(dir, 'pear.json')
  try {
    write(config, { multisig })
    const signing = new Signing({ config, pear })
    await signing.ready()
    return signing.link
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

export function toLink(source) {
  return SOURCE.test(source) ? `pear://${source.split('.').pop()}` : null
}

function isCode(code) {
  return typeof code === 'string' && CODE.test(code)
}
