import Hypercore from 'hypercore'
import HypercoreStorage from 'hypercore-storage'
import Corestore from 'corestore'
import safetyCatch from 'safety-catch'
import c from 'compact-encoding'
import b4a from 'b4a'
import hid from 'hypercore-id-encoding'
import fs from 'fs'
import AbortController from 'bare-abort-controller'

import { Identity } from '@cero-base/core/identity'
import { Network } from '@cero-base/core/network'
import { Mailbox } from '@cero-base/core/mailbox'
import { Pairing } from '@cero-base/core/pairing'
import { Invite } from '@cero-base/core/invite'
import { epochEntries } from '@cero-base/core/database/encryption'
import { CeroError } from '@cero-base/core/errors'

import { Handle, Ref } from './handle/index.js'
import { Local, box } from './local/index.js'
import { Bluetooth } from './lib/bluetooth.js'
import * as verbs from './lib/operators.js'
import { peek } from './lib/peek.js'
import { address } from './lib/mail.js'
import { t, schema } from './lib/spec.js'
import { TIMEOUT, WRITE_BUFFER } from './lib/constants.js'
import { commit, flush, lock, nextOf, settle, staging, sweep } from './lib/swap.js'

export { Handle, Ref, Local }
export * from './lib/operators.js'
export { peek } from './lib/peek.js'
export { address } from './lib/mail.js'
export { t, schema } from './lib/spec.js'

/**
 * @typedef {import('./handle/index.js').Context} Context
 */

/**
 * @typedef {object} CeroOpts
 * @property {string} [phrase]                         The identity's BIP-39 phrase, as `cero.phrase(me)` gives it: on a new `dir` it recovers that identity.
 * @property {string} [invite]                         A device invite, as `cero.invite(me)` gives it on another device of yours: on a new `dir` this device joins that identity once a device of it accepts, with no phrase.
 * @property {(id: string) => void} [onrequest]         With `invite`: called with the request's id as it is sent, the same id `me.requests` shows on the accepting device.
 * @property {12 | 24} [words]                         Mnemonic length when generating a fresh identity.
 * @property {string | null} [name]                    Friendly device name persisted on the identity claim.
 * @property {boolean} [isMobile]                      Marks this device as mobile.
 * @property {Array<{ host: string, port: number }>} [bootstrap]  Custom DHT bootstrap nodes.
 * @property {Array<string | Uint8Array>} [relayThrough]  Blind relay public keys. Two devices that cannot connect direct, as on mobile carriers, connect through one; the relay forwards encrypted bytes and reads nothing. Direct connections stay direct.
 * @property {(remotePublicKey: Uint8Array, payload: unknown) => boolean} [firewall]  Incoming-connection filter: `true` refuses the connection.
 * @property {string} [channel]                        Optional network-isolation label; only same-channel peers connect.
 * @property {Array<string | Uint8Array>} [mirrors]    Blind-peer public keys. Handles and files are mirrored through them so peers sync even when never online at the same time. Mirrors hold only encrypted blocks — they never read your data.
 * @property {{ active?: number, idle?: number, known?: number, connections?: number }} [presence]  How many handles search and announce at once besides the ones in use, the ms one stays on after its last use, how many devices a handle keeps to dial by their keys, and how many connections the device keeps at once.
 * @property {(err: Error) => void} [onerror]            Where background errors go; the console without one.
 * @property {number} [keepOpen]                     How many handles stay open after their last close, for a reopen; one more closes the least recently used, 0 closes at once. Defaults to 16.
 * @property {number} [recoveryTimeout]                Max wait to find another device and be admitted, in ms. Defaults to 30000.
 * @property {Uint8Array} [storageKey]                 32-byte key encrypting local key material (master seed, device keypairs) at rest. Source it from the OS keychain — cero never stores it.
 * @property {import('./extensions/index.js').Extension[]} [extensions]  The extensions this instance runs, instead of the ones the spec carries. Build with the same list.
 * @property {{ on?: boolean, topic?: string, backend?: object | null, maxOutbound?: number, maxInbound?: number, pipe?: 'l2cap' | 'gatt' }} [bluetooth]  Bluetooth at start: `on` (off by default) and `topic` (the default one, else the channel's own); the app turns the radio on and off with `cero.nearby`, and nothing is stored. `maxOutbound`/`maxInbound` cap concurrent outbound links and inbound sessions. `pipe` picks the data pipe, `'l2cap'` (default, faster) or `'gatt'`; both peers must match. `backend` injects a bare-bluetooth-shaped backend (tests); with none on the host, `status.nearby` reads `'unsupported'`.
 * @property {import('./lib/media.js').Bindings} [webrtc]  The WebRTC calls run their media on where Cero runs in the UI itself; a window's own without it, none in a worker.
 */

/**
 * Open (or create) a cero handle at `dir`.
 *
 * @param {string} dir       Data directory.
 * @param {import('./lib/spec.js').Spec} spec  Built spec, the output of `cero/build`.
 * @param {CeroOpts} [opts]
 * @returns {Promise<Context>}
 */
async function start(dir, spec, opts = {}) {
  if (typeof dir !== 'string' || !dir) throw CeroError.INVALID('dir must be a non-empty string')
  if (!spec) throw CeroError.REQUIRED('spec')
  const bt = opts.bluetooth ?? {}
  if (typeof bt !== 'object') {
    throw CeroError.INVALID('bluetooth takes { on, topic, pipe, maxOutbound, maxInbound }')
  }
  // refused before anything is stored
  if (opts.phrase) Identity.toSeed(opts.phrase)

  // a swap hands on the lock it holds
  const held = opts.lock ?? (await lock(dir, opts.recoveryTimeout ?? TIMEOUT))
  let storage = null
  let store = null
  let local = null
  let network = null
  let mailbox = null
  let discovery = null
  let bluetooth = null
  let me = null
  // background failures reach opts.onerror, else the console, never silence
  const onerror = opts.onerror || ((err) => console.error(err))
  opts = { ...opts, onerror }
  // any failure during open must close what opened, or the storage lock leaks
  try {
    await settle(dir)
    storage = new HypercoreStorage(`${dir}/main`, { writeBufferSize: WRITE_BUFFER })
    await storage.ready()
    await sweep(dir)
    await held.close()
    await fs.promises.chmod(`${dir}/main`, 0o700)
    store = new Corestore(storage, { manifestVersion: 2 })
    await store.ready()
    store.watch((core) => {
      const session = new Hypercore({ core, weak: true })
      session.on('verification-error', onerror)
      session.on('invalid-request', onerror)
      session.on('conflict', () => onerror(CeroError.CONFLICT(`fork on core ${session.id}`)))
    })

    local = new Local(null, spec, { store, storageKey: opts.storageKey })
    await local.ready()

    const device = (await local.store.get('keypair')).data
    const done = !!device && !device.setup
    if (done && opts.invite) {
      throw CeroError.INVALID('dir holds an identity: a device invite needs a fresh one')
    }
    // a device invite, this launch's or the one a killed launch was waiting on
    const left = await pendingLink(local)
    if (done && left) await local.store.del('joins', left.id)
    const pending = done || opts.phrase ? null : left
    const linking = !done && !opts.phrase && !!(opts.invite || pending)
    const resolved = linking ? null : await resolveIdentity(opts, local, done)
    // cero creates only an identity it minted, in this launch or in the killed one it resumes
    const creating =
      !done && !linking && !opts.phrase && (resolved.fresh || device?.setup === 'create')
    const recovering = !done && !linking && !creating
    const setup = done ? null : linking ? 'link' : creating ? 'create' : 'recover'
    const keyPair =
      done || device?.setup === setup
        ? { publicKey: device.publicKey, secretKey: device.secretKey }
        : Identity.randomKeyPair()
    // the key before the seed: a seed stored without its create would read as one to recover
    if (!done && device?.setup !== setup) {
      await local.store.set('keypair', { ...keyPair, setup })
    }
    if (resolved?.minted) {
      await local.store.set('master', { seed: resolved.identity.seed })
      await local.store.set('device', pack(resolved.identity))
    }
    const timeout = opts.recoveryTimeout ?? TIMEOUT

    // a storage remembers its channel; reopening under another would silently rejoin the global network
    const stored = (await local.store.get('environment')).data?.channel ?? null
    const wanted = opts.channel ?? null
    if (stored == null && wanted != null) {
      await local.store.set('environment', { channel: wanted })
    } else if (stored != null && stored !== wanted) throw CeroError.CHANNEL_MISMATCH()

    network = new Network({
      bootstrap: opts.bootstrap,
      relayThrough: opts.relayThrough,
      firewall: opts.firewall,
      channel: opts.channel,
      store,
      mirrors: opts.mirrors,
      presence: opts.presence,
      onerror
    })
    // it readies the network once what its inbox left to erase is erased
    mailbox = new Mailbox({
      network,
      inbox: box(local.store, 'inbox'),
      outbox: box(local.store, 'outbox'),
      onerror
    })
    await mailbox.ready()
    // the link first: who this device is comes with the reply
    const linked = linking
      ? await ask(local, mailbox, spec, { ...opts, writer: keyPair, timeout }, pending)
      : null
    const identity = linked ? linked.identity : resolved.identity
    // the radio before the pointer read: a phrase recovers from a device in range, no internet
    bluetooth = new Bluetooth(network, { ...bt, identity, keyPair })
    await bluetooth.ready()
    discovery = network.join(identity.topic)

    // the pointer core: identity-signed, written once by the creating device, holds the root key
    const pointer = store.get({ manifest: pointerManifest(store, identity) })
    await pointer.ready()
    network.attach(pointer)

    // a swap replaced or closed while it waits stops reading
    if (opts.signal?.aborted) throw CeroError.CLOSED('Swap')
    opts.signal?.addEventListener('abort', () => pointer.close().catch(safetyCatch))
    const key = recovering ? await readPointer(pointer, timeout) : linked?.key

    me = new Handle({
      storage,
      store,
      local,
      discovery,
      identity,
      network,
      mailbox,
      spec,
      opts,
      dir,
      key,
      keyPair,
      epochs: linked?.epochs,
      bluetooth,
      bootstrap: done
        ? null
        : {
            name: opts.name || null,
            isMobile: opts.isMobile === true,
            recovering: recovering || linking,
            timeout
          }
    })
    // stopped before it has its seat, it stops waiting: the device that seats it may be gone. Seated, it opens whole
    opts.signal?.addEventListener('abort', () => {
      if (!me.store.writable) me.store.close().catch(safetyCatch)
    })
    // an extension's hooks see every op the root applies; what else it calls waits for the open
    const setups = Promise.all(me.extensions.map(async (ext) => ext.setup?.(me)))
    setups.catch(() => {}) // a failed setup surfaces below, once the root can close
    await me.ready()
    me.once('close', () => pointer.close().catch(safetyCatch))

    if (!done) {
      if (creating && pointer.length === 0) {
        // signed per append: a keypair handed to the store would be kept on disk
        const signer = await Identity.keyPair(identity.seed)
        await pointer.append(c.encode(c.fixed32, me.store.key), { keyPair: signer })
      }
      if (linked) await local.store.set('device', pack(identity))
      // the join row goes last: until the setup clears, a killed launch resumes the link from it
      await local.store.set('keypair', { setup: null })
      if (linked) await local.store.del('joins', linked.id)
    }

    for (const off of await setups) {
      if (typeof off === 'function') me.once('close', off)
    }

    return me
  } catch (err) {
    // before the root opens, tear the raw resources down in reverse order
    if (me?.opened) await me.close().catch(safetyCatch)
    else {
      await me?.store.close().catch(safetyCatch)
      await discovery?.destroy().catch(safetyCatch)
      await bluetooth?.close().catch(safetyCatch)
      await mailbox?.close().catch(safetyCatch)
      await network?.close().catch(safetyCatch)
      await local?.close().catch(safetyCatch)
      await store?.close().catch(safetyCatch)
      await storage?.close().catch(safetyCatch)
    }
    await held.close().catch(safetyCatch)
    throw err
  }
}

/**
 * Switch this device to the identity of a recovery phrase. That identity opens beside `me` and
 * recovers from a device of it; once it has opened, `me` closes and its data is deleted. A failure
 * leaves `me` as it was, and the phrase of `me`'s own identity resolves `me`.
 *
 * @param {Context} me  The root to restore.
 * @param {string} phrase  The identity's BIP-39 phrase, as `cero.phrase(me)` gives it.
 * @returns {Promise<Handle>}  Freshly restored root handle.
 */
export async function restore(me, phrase) {
  if (!me?._dir) throw CeroError.INVALID('me must be a cero instance')
  if (!phrase) throw CeroError.REQUIRED('phrase')

  const current = new Identity({ seed: Identity.toSeed(phrase) })
  await current.ready()
  if (current.id === me.identity.id) return me
  return swap(me, { phrase })
}

/**
 * Link this device to the identity behind a device invite, as a new device of it with no phrase on
 * it. It opens beside `me`; once accepted, `me` closes and its data is deleted. A denial or a failure
 * leaves `me` as it was.
 *
 * @param {Context} me  The root to replace.
 * @param {string} invite  A device invite, as `cero.invite(me)` gives it on a device of that identity.
 * @param {{ onrequest?: (id: string) => void }} [opts]  `onrequest`: the request's id as it is sent, the one the accepting device sees in `me.requests`.
 * @returns {Promise<Handle>}  The linked root handle.
 */
export async function link(me, invite, { onrequest } = {}) {
  if (!me?._dir) throw CeroError.INVALID('me must be a cero instance')
  if (!invite) throw CeroError.REQUIRED('invite')
  const device = Invite.parse(invite).data?.byteLength === 32
  if (!device) throw CeroError.INVALID_INVITE('not a device invite')
  // the other device is in someone's other hand: the wait for its reply is the invite's lifetime, deny ends it
  return swap(me, { invite, onrequest, replyTimeout: 0 })
}

// Another identity comes in beside this one: `me` stays open and untouched until the new one has opened, so a
// failed, denied or replaced restore or link leaves the device as it was. A newer swap replaces one still waiting,
// and a close of `me` stops it until it commits
async function swap(me, opts) {
  // several may wait on the same one: each stops whichever runs by its turn, so one runs at a time
  while (me._swap) await me._swap.abort()
  if (me.closing || me.closed) throw CeroError.CLOSED('Handle')
  // everything carries over except the identity, the channel above all
  const { _dir: dir, spec, _opts: was } = me
  const carried = {
    ...was,
    phrase: undefined,
    invite: undefined,
    onrequest: undefined,
    lock: undefined
  }
  let held = null
  const ac = new AbortController()
  let finished = () => {}
  const done = new Promise((resolve) => (finished = resolve))
  const running = { done, committing: false, abort: () => (ac.abort(), done) }
  me._swap = running
  try {
    // one radio: the incoming identity takes it while it opens, and gives it back if it does not
    await me._bluetooth?.suspend()
    await staging(dir, async () => {
      let opened = null
      try {
        opened = await start(nextOf(dir), spec, { ...carried, ...opts, signal: ac.signal })
        await opened.close()
        await flush(dir)
        // from before this identity closes until the new one is open in its place, no launch opens the dir
        held = await lock(dir, carried.recoveryTimeout ?? TIMEOUT)
        // checked and marked in one step: a close of `me` stopped it by now, or waits for it from here
        if (ac.signal.aborted) throw CeroError.CLOSED('Swap')
        running.committing = true
      } catch (err) {
        await opened?.close().catch(safetyCatch)
        await me._bluetooth?.resume().catch(safetyCatch)
        throw ac.signal.aborted ? CeroError.CLOSED('Swap') : err
      }
      // past here the new identity is whole on disk: a failed rename leaves main.old for the next launch to settle
      await me._end()
      await commit(dir)
    })
    return await start(dir, spec, { ...carried, lock: held })
  } finally {
    await held?.close().catch(safetyCatch)
    if (me._swap === running) me._swap = null
    finished()
  }
}

// the facade: cero.put and import { put } are the same function
/** @type {typeof start & typeof verbs & { t: typeof t, schema: typeof schema, peek: typeof peek, restore: typeof restore, link: typeof link }} */
export const cero = Object.assign(start, verbs, { t, schema, peek, restore, link, address })

function pointerManifest(store, identity) {
  return { version: store.manifestVersion, signers: [{ publicKey: identity.publicKey }] }
}

async function readPointer(pointer, timeout) {
  try {
    return c.decode(c.fixed32, await pointer.get(0, { timeout }))
  } catch {
    throw CeroError.TIMEOUT('recovery: finding a device of this identity')
  }
}

// the identity as this device holds it: stored, or minted now from the phrase or afresh
async function resolveIdentity(opts, local, done) {
  const provided = opts.phrase ? Identity.toSeed(opts.phrase) : null
  const seed = (await local.store.get('master')).data?.seed ?? null
  const row = (await local.store.get('device')).data
  if (done && seed && !row) {
    throw CeroError.INVALID('this storage predates device keys: recreate it')
  }
  const same =
    row && provided ? b4a.equals((await Identity.keyPair(provided)).publicKey, row.identity) : true
  // another identity comes in only through restore, which wipes this one first
  if (done && !same) throw CeroError.INVALID('dir holds another identity: switch with cero.restore')
  // a phrase given to an unfinished setup takes over from the identity it minted
  if (row && same) return { identity: await unpack(row, seed), fresh: false, minted: false }
  // a launch killed before its device row goes on from the seed it stored
  const identity = new Identity({ seed: provided ?? seed, words: opts.words })
  await identity.ready()
  return { identity, fresh: !provided && !seed, minted: true }
}

// the root's own join in the joins rows
const LINK = 'root'

async function pendingLink(local) {
  const { data: rows } = await local.store.get('joins')
  return rows.find((row) => row.type === LINK) ?? null
}

// the root's join: this device, bare, knocks with the invite and waits for a device of the identity
// to let it in. What it learns is kept in its joins row, so a killed launch resumes it
async function ask(local, mailbox, spec, opts, pending) {
  const { invite, writer, onrequest, timeout, replyTimeout = timeout, signal } = opts
  const parsed = Invite.parse(invite ?? pending.invite)
  if (parsed.data?.byteLength !== 32) throw CeroError.INVALID_INVITE('not a device invite')
  const secret = pending?.device ?? Identity.randomKeyPair().secretKey
  const device = { publicKey: secret.subarray(32), secretKey: secret }
  const row = {
    ...pending,
    id: b4a.toHex(parsed.discoveryKey),
    type: LINK,
    invite: invite ?? pending.invite,
    publicKey: writer.publicKey,
    secretKey: writer.secretKey,
    device: secret
  }
  await local.store.put('joins', row)
  let reply = row.key
    ? { ...row, epochs: row.epochs ? c.decode(epochEntries, row.epochs) : [] }
    : null
  if (!reply) {
    const { store } = mailbox.network
    try {
      const signers = [{ publicKey: writer.publicKey }]
      onrequest?.(hid.encode(Hypercore.key({ version: store.manifestVersion, signers })))
      // the reply is kept before the join settles, a denial forgets the join
      const keep = async (answer) => {
        if (answer instanceof Error) return local.store.del('joins', row.id)
        const { key, encryptionKey, epochs, proof } = answer
        const kept = { ...row, key, encryptionKey, epochs: c.encode(epochEntries, epochs), proof }
        await local.store.put('joins', kept)
      }
      const identity = new Identity({ device, bare: true })
      await identity.ready()
      reply = await Pairing.join(mailbox, row.invite, {
        identity,
        spec,
        writer,
        timeout: replyTimeout,
        keep,
        signal
      })
    } catch (err) {
      // an expired invite leaves no join a later launch could resume
      if (err.code === 'EXPIRED') await local.store.del('joins', row.id)
      throw err
    }
  }
  // the chain the accepting device wrote ends at this device, under the identity the invite named
  const chained = Identity.verify(reply.proof, null, parsed.data)
  if (!chained || !b4a.equals(chained.device, device.publicKey)) {
    throw CeroError.INVALID('the reply does not link this device to the identity of the invite')
  }
  const { encryptionKey, proof } = reply
  const identity = new Identity({ publicKey: parsed.data, encryptionKey, device, proof })
  await identity.ready()
  return { identity, key: reply.key, epochs: reply.epochs, id: row.id }
}

function pack({ device, proof, publicKey, encryptionKey }) {
  const { publicKey: key, secretKey } = device
  return { publicKey: key, secretKey, proof, identity: publicKey, encryptionKey }
}

async function unpack({ publicKey, secretKey, proof, identity: key, encryptionKey }, seed) {
  const device = { publicKey, secretKey }
  const identity = new Identity({ publicKey: key, encryptionKey, device, proof, seed })
  await identity.ready()
  return identity
}
