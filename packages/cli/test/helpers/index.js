import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import createTestnet from '@hyperswarm/testnet'

import { read, write } from '../../src/files.js'
import { Project } from '../../src/project.js'
import { Room } from '../../src/room.js'
import { Seeds } from '../../src/seeds.js'
import { Session } from '../../src/session.js'
import { Signing } from '../../src/signing.js'

const HOSTS = ['darwin-arm64', 'linux-x64', 'win32-x64']

export const toKey = (seed) =>
  seed
    .replace(/[^a-z0-9]/g, '')
    .padEnd(52, '0')
    .slice(0, 52)
export const toLink = (seed) => `pear://${toKey(seed)}`
export const toVerlink = (seed, length = 4) => `pear://0.${length}.${toKey(seed)}`

export async function makeTestnet(t) {
  const net = await createTestnet(3)
  t.teardown(() => net.destroy(), { order: 100 })
  return net
}

export async function makeRoom(t, testnet, name, dir) {
  const room = new Room({ dir: dir || (await t.tmp()), name, bootstrap: testnet.bootstrap })
  t.teardown(() => room.close().catch(() => {}), { order: 5 })
  await room.ready()
  return room
}

export async function makeRooms(t, ...guests) {
  const testnet = await makeTestnet(t)
  const owner = await makeRoom(t, testnet, 'alice')
  await owner.create('Chat')
  const rooms = [owner]
  for (const name of guests) {
    const room = await makeRoom(t, testnet, name)
    await room.join(await owner.invite())
    rooms.push(room)
  }
  return { testnet, rooms }
}

export async function makeSession(t, { room, project = null, pear, key = null }) {
  const seeds = new Seeds(follow)
  const session = new Session({ room, project, pear, seeds, dir: room.dir })
  session.keys = { key: key }
  t.teardown(() => seeds.close())
  await session.ready()
  await session.loading
  return session
}

export async function link(main, other) {
  const code = await main.devices.invite()
  if (!main.devices.owns(code)) throw new Error(code)
  let shown = null
  const linked = other.devices.link(code, (id) => (shown = id))
  linked.catch(() => {})
  const request = await asking(main)
  await waitFor(() => shown)
  if (shown !== request.id) throw new Error(`${shown} is not ${request.id}`)
  await Promise.all([main.devices.accept(request), linked])
}

export async function asking({ devices }) {
  let stop = null
  const request = await new Promise((resolve) => (stop = devices.requests(resolve)))
  stop()
  return request
}

export function reach(session, step) {
  return waitFor(async () => {
    await session.sync()
    return session.step === step
  })
}

export async function makeProject(t, pear, pkg) {
  const dir = await t.tmp()
  write(path.join(dir, 'package.json'), { name: 'chat', version: '1.0.0', ...pkg })
  return new Project({ dir, home: await t.tmp(), pear })
}

export function makeApp(dir, host) {
  const ext = { darwin: 'app', linux: 'AppImage', win32: 'msix' }[host.split('-')[0]]
  const out = path.join(dir, 'out', host)
  fs.mkdirSync(out, { recursive: true })
  const file = path.join(out, `chat.${ext}`)
  write(file, {})
}

export async function makeSigning(t, pear, { quorum = 2, namespace = 'chat' } = {}) {
  const config = path.join(await t.tmp(), 'pear.json')
  write(config, { multisig: { publicKeys: ['a', 'b', 'c'], namespace, quorum } })
  const signing = new Signing({ config, pear })
  await signing.ready()
  return signing
}

export async function makeReady(t, pear, { hosts = HOSTS.slice(0, 1), ...pkg } = {}) {
  const project = await makeProject(t, pear, pkg)
  await project.setup(['a', 'b', 'c'], 2)
  const signing = new Signing({ config: project.file, pear })
  await signing.ready()
  for (const host of hosts) makeApp(project.dir, host)
  return { project, signing }
}

export async function makeTools(t, tools, PATH = os.getEnv('PATH')) {
  const dir = await t.tmp()
  for (const [name, script] of Object.entries(tools)) {
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  }
  const before = os.getEnv('PATH')
  os.setEnv('PATH', `${dir}:${PATH}`)
  t.teardown(() => os.setEnv('PATH', before))
  return dir
}

export function makePear() {
  const calls = []
  const commits = []
  const apps = new Map()
  const builds = new Map()
  const requests = new Map()
  let links = 0

  const commands = {
    touch: () => ({ final: { link: toLink(`touch${++links}`) } }),
    info: ([link]) => {
      const app = apps.get(link)
      return app ? { info: app } : {}
    },
    build: (args) => {
      const { version, upgrade } = read(option(args, 'package'))
      const targets = HOSTS.filter((host) => option(args, `${host}-app`))
      builds.set(option(args, 'target'), { version, upgrade, targets })
      return { final: {} }
    },
    stage: ([link, dir]) => {
      const verlink = link.replace('pear://', 'pear://0.4.')
      builds.set(verlink, builds.get(dir))
      return { addendum: { verlink } }
    },
    provision: ([verlink, link, base]) => {
      const { version, upgrade, targets } = builds.get(verlink)
      publish(link, version, targets, { base, upgrade })
      return { final: {} }
    },
    'multisig link': (args) => ({ final: { link: toLink(target(args)) } }),
    'multisig request': ([config, source]) => {
      const request = `request${requests.size + 1}`
      requests.set(request, { source, dst: toLink(target([config])) })
      return { final: { request } }
    },
    'multisig verify': ([config, source, request, ...signatures]) => {
      const { publicKeys, quorum } = read(option([config], 'config')).multisig
      const total = signers(source, request, signatures, publicKeys).size
      const dstKey = requests.get(request).dst.replace('pear://', '')
      return { final: { dstKey, quorum: { amount: quorum, total } } }
    },
    'multisig commit': ([config, source, request, ...signatures]) => {
      const { publicKeys, quorum } = read(option([config], 'config')).multisig
      const signed = signers(source, request, signatures, publicKeys).size
      const { version, upgrade, targets, base } = apps.get(source)
      const { dst } = requests.get(request)
      const live = apps.get(dst)
      if (live && live.source !== source && live.verlink !== base) {
        throw new Error('The source does not extend the live link')
      }
      commits.push({ version, signed, quorum, dst, upgrade })
      const hosts = targets.map(({ platform }) => platform)
      publish(dst, version, hosts, { source, upgrade })
      return { final: {} }
    }
  }

  async function pear(command, args = []) {
    calls.push([command, ...args])
    const first = args.findIndex((arg) => !arg.startsWith('--'))
    if (first !== -1 && args.slice(first).some((arg) => arg.startsWith('--'))) {
      throw new Error('Invalid response')
    }
    const data = commands[command](args)
    return (tag) => data[tag]
  }

  function signers(source, request, signatures, publicKeys) {
    if (requests.get(request)?.source !== source) throw new Error('Invalid request')
    const keys = signatures.map((code) => {
      const [, signed, key] = code.match(/^(request\d+)by([a-z]+?\d*?)(?:x\d+)?$/) || []
      if (signed !== request || !publicKeys.includes(key)) throw new Error('Invalid response')
      return key
    })
    return new Set(keys)
  }

  function publish(link, version, hosts = HOSTS.slice(0, 1), from) {
    const length = (apps.get(link)?.length || 3) + 1
    const verlink = link.replace('pear://', `pear://0.${length}.`)
    const targets = hosts.map((host) => ({ platform: host, size: 1 }))
    const app = { link, verlink, length, version, targets, upgrade: link, writable: true, ...from }
    apps.set(link, app).set(verlink, app)
  }

  return Object.assign(pear, { calls, commits, commands, publish, signers })
}

function follow() {
  const { promise, resolve } = Promise.withResolvers()
  return { done: promise, stop: resolve }
}

export async function waitFor(fn, { timeout = 30000 } = {}) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = await fn()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`timeout (${timeout}ms) waiting for: ${fn}`)
}

function target(args) {
  const { namespace, quorum, publicKeys } = read(option(args, 'config')).multisig
  return `${namespace}${quorum}of${publicKeys.join('')}`
}

function option(args, name) {
  const flag = `--${name}=`
  return args.find((arg) => arg.startsWith(flag))?.slice(flag.length)
}
