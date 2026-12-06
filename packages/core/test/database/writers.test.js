import test from 'brittle'

import { Database } from '../../src/database/index.js'
import { Identity } from '../../src/identity/index.js'
import { makeStore, waitFor, admit } from '../helpers/index.js'
import { spec } from '../fixtures/spec/index.js'

test.configure({ timeout: 60000 })

async function device(t, opts = {}) {
  const { store } = await makeStore(t, { columnFamilies: ['cero/local'] })
  const db = new Database({ store, identity: await Identity.create(), spec, ...opts })
  await db.ready()
  t.teardown(() => db.close().catch(() => {}), { order: 5 })
  return db
}

// one stream between two devices, as a connection carries it
function connect(a, b) {
  const s1 = a.bee.replicate(true)
  const s2 = b.bee.replicate(false)
  s1.pipe(s2).pipe(s1)
  s1.on('error', () => {})
  s2.on('error', () => {})
  return () => {
    s1.destroy()
    s2.destroy()
  }
}

const has = async (db, id) => !!(await db.get('messages', id)).data

// a phone that wrote and went away before anyone fetched it: a peer hears of the
// new length, nobody holds the block
async function lost(db) {
  await db.put('messages', { text: 'never sent' })
  await db.bee.local.clear(db.bee.local.length - 1)
}

test('writers whose last block nobody holds do not keep an untrusted device off the admin', async (t) => {
  const encryptionKey = Identity.randomBytes(32)
  const admin = await device(t, { encryptionKey })
  await admin.bootstrap({ name: 'admin' })

  const room = { key: admin.key, encryptionKey }
  const gone = [await device(t, room), await device(t, room)]
  const mirror = await device(t, room)

  const links = []
  for (const db of [...gone, mirror]) {
    links.push(connect(admin, db))
    await admit(admin, db)
    await waitFor(() => db.writable)
  }
  const { data: last } = await admin.put('messages', { text: 'all here' })
  for (const db of [...gone, mirror]) await waitFor(() => has(db, last.id))
  for (const unlink of links) unlink()

  for (const db of gone) await lost(db)
  const heads = gone.map((db) => ({ key: db.writerKey, length: db.bee.local.length }))

  // the admin hears of their lengths, then they are gone for good
  for (const [i, db] of gone.entries()) {
    const unlink = connect(admin, db)
    await waitFor(() => admin.bee.writers.get(heads[i].key)?.core?.length === heads[i].length)
    unlink()
    await db.close()
  }

  connect(admin, mirror)
  mirror.bee.writers.maxUntrustedWriters = 3

  // the mirror writes, so the admin's writer is no head on it and is let go
  const { data: mine } = await mirror.put('messages', { text: 'from the mirror' })
  await waitFor(() => has(admin, mine.id))
  await waitFor(() => mirror.bee.writers.get(admin.writerKey) === null)

  // it hears of the lost writes, as a peer announcing them tells it
  mirror.bee.hintWakeup(heads)
  await waitFor(() => mirror.bee.writers.size === 3)
  // and stays there a pass: one starved at a single look may have peers still attaching
  await mirror.bee.update()
  t.pass('the mirror is at its limit, on writers it cannot fetch')

  const { data: news } = await admin.put('messages', { text: 'for the mirror' })
  await t.execution(
    waitFor(() => has(mirror, news.id)),
    'the mirror follows the admin'
  )
})
