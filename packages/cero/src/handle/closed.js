import b4a from 'b4a'
import Hypercore from 'hypercore'
import hid from 'hypercore-id-encoding'
import safetyCatch from 'safety-catch'

import { SERVED } from '../lib/constants.js'
import { topical } from './topics.js'

/**
 * The rooms closed here that Cero opens on its own, `limit` at a time, in the order they came, one job of a room at a
 * time. A room already waiting runs the newest job given for it; one given a job as it runs runs again after. A job
 * reports its own failures.
 *
 * @param {number} limit
 */
export function turns(limit) {
  const waiting = new Map()
  const running = new Set()
  let paused = false
  const next = () => {
    for (const [key, job] of waiting) {
      if (running.size >= limit || paused) return
      if (running.has(key)) continue
      waiting.delete(key)
      running.add(key)
      const done = () => {
        running.delete(key)
        next()
      }
      job().then(done, done)
    }
  }
  return {
    /** @param {string} key @param {() => Promise<unknown>} job */
    add(key, job) {
      waiting.set(key, job)
      next()
    },
    /** @param {string} key */
    has: (key) => waiting.has(key),
    get size() {
      return waiting.size + running.size
    },
    // a device asleep opens none
    pause() {
      paused = true
    },
    resume() {
      paused = false
      next()
    }
  }
}

/**
 * Open a room closed here on its turn once another device's block lands in it: held until its view applied every
 * writer up to the length that signalled, then read onto its row by `root._readers` and closed again. A signal
 * names the room and nothing else. A room open here applies what lands on its own; one the app opens meanwhile stays
 * open for it.
 *
 * @param {import('./index.js').Handle} root
 * @returns {() => void}  Stops hearing.
 */
export function follow(root) {
  const store = root.store.store
  const rooms = new Map() // room key, hex → the room's key and the length each writer grew to, until it applied it
  // a core a room's writer writes to names the room: autobee keeps the room's key on it as `referrer`, a view none
  const hook = (core) => {
    const session = new Hypercore({ core, weak: true })
    // read once it is written: autobee tags a writer after opening it
    let referrer = null
    session.on('append', async () => {
      // this device's own writes are no news here
      if (session.writable) return
      const length = session.length
      referrer ??= await session.getUserData('referrer').catch(() => null)
      if (referrer) hear(referrer, session.key, length)
    })
  }
  store.watch(hook)
  return () => store.unwatch(hook)

  function hear(key, writer, length) {
    const hex = b4a.toHex(key)
    const room = rooms.get(hex) || { key, wants: new Map() }
    rooms.set(hex, room)
    want(room.wants, writer, length)
    root._turns.add(hex, () => read(hex))
  }

  // what lands as the room applies is waited for in this turn; what lands once it applied, in the next
  async function read(hex) {
    const room = rooms.get(hex)
    if (!room) return
    try {
      const id = hid.encode(room.key)
      // a root closing opens nothing more
      if (root.closing || busy(root, id)) return
      // a room left or removed, or whose keys this device lacks, says so on its row
      const { data: row } = await root.store.get('handles', id)
      if (!topical(row)) return
      const child = await root._load(row.type, id)
      try {
        const applied = await caughtUp(child.store, room.wants)
        rooms.delete(hex)
        if (applied) for (const reader of root._readers) await reader(child)
      } finally {
        await (child._refs > 1 ? child.close() : child._end())
      }
    } catch (err) {
      if (!root.closing) root._onerror(err)
    } finally {
      if (rooms.get(hex) === room) rooms.delete(hex)
    }
  }
}

// open here, opening, or opened by a pass telling it a removal, which waits for a peer longer than a turn here
function busy(root, id) {
  return (
    root._loading.has(id) || root._tellings.has(id) || [...root.children].some((c) => c.id === id)
  )
}

// a writer's length a room waits for, the newest
function want(wants, key, length) {
  const hex = b4a.toHex(key)
  if ((wants.get(hex)?.length ?? 0) < length) wants.set(hex, { key, length })
}

// whether a room's view applies every writer up to the length it waits for before SERVED ms pass with nothing
// applied
function caughtUp(db, wants) {
  return new Promise((resolve) => {
    let timer = null
    let checking = false
    let again = false
    const done = (yes) => {
      clearTimeout(timer)
      db.off('update', check)
      db.off('apply', check)
      db.off('close', closed)
      resolve(yes)
    }
    const closed = () => done(false)
    // a batch that changed no row wakes no update: the last look before giving up sees it
    const last = () => applied(db, wants).then(done, () => done(false))
    const check = async () => {
      if (checking) return (again = true)
      checking = true
      try {
        do {
          again = false
          if (db.closing || db.closed) return done(false)
          if (await applied(db, wants)) return done(true)
        } while (again)
        clearTimeout(timer)
        timer = setTimeout(last, SERVED)
      } catch (err) {
        safetyCatch(err)
        done(false)
      } finally {
        checking = false
      }
    }
    db.on('update', check)
    db.on('apply', check)
    db.once('close', closed)
    check()
  })
}

async function applied(db, wants) {
  for (const { key, length } of wants.values()) {
    const info = await db.bee.system.get(key)
    if ((info?.length ?? 0) < length) return false
  }
  return true
}
