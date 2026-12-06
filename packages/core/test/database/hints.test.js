import test from 'brittle'
import b4a from 'b4a'
import Corestore from 'corestore'
import Autobee from 'autobee'
import crypto from 'hypercore-crypto'

import { EpochAutobee, Keyring } from '../../src/database/encryption.js'

// a writer added in each flush: past 255 the system tree is a root over leaves, their keys spread
// over the blocks they were added in
async function apply(nodes, view, host) {
  for (const node of nodes) await host.addWriter(node.value, { isIndexer: false })
}

async function open(t, dir, key, encryptionKey) {
  const bee = new EpochAutobee(new Corestore(dir), key, {
    apply,
    encryptionKey,
    keyring: new Keyring()
  })
  t.teardown(() => bee.close().catch(() => {}), { order: 5 })
  await bee.ready()
  return bee
}

// a room of `n` writers, opened again and settled
async function reopened(t, n) {
  const dir = await t.tmp()
  const encryptionKey = crypto.randomBytes(32)
  const first = await open(t, dir, null, encryptionKey)
  const writers = []
  for (let i = 0; i < n; i++) {
    writers.push(crypto.randomBytes(32))
    await first.append(writers[i])
  }
  await first.close()

  const bee = await open(t, dir, first.key, encryptionKey)
  await bee.update()
  return { bee, writers }
}

// the blocks of a core read while `fn` runs: index → times read
function reading(core) {
  let reads = null
  const get = core.get.bind(core)
  core.get = (index, opts) => {
    if (reads !== null) reads.set(index, (reads.get(index) || 0) + 1)
    return get(index, opts)
  }
  return async (fn) => {
    reads = new Map()
    try {
      await fn()
      return [...reads].sort((a, b) => a[0] - b[0])
    } finally {
      reads = null
    }
  }
}

const hinted = (writers) => writers.map((key) => ({ key, length: 1 }))
const total = (reads) => reads.reduce((n, [, times]) => n + times, 0)

test('hinted writers: a tree held whole reads what looking up one at a time reads', async (t) => {
  const { bee, writers } = await reopened(t, 300)
  const tree = bee.system.bee
  const read = reading(tree.core)

  // nothing of the tree cached, as at a start
  tree.cache.empty()
  const sorted = [...writers].sort(b4a.compare)
  const alone = await read(async () => {
    for (const key of sorted) await bee.system.get(key)
  })

  tree.cache.empty()
  let together = null
  const filter = bee._filterHints.bind(bee)
  bee._filterHints = async (hints) => {
    let results = null
    together = await read(async () => {
      results = await filter(hints)
    })
    return results
  }
  bee.hintWakeup(hinted(writers))
  await bee.update()

  t.ok(tree.root.value.children.length > 1, 'the tree is a root over leaves')
  t.is(total(together), total(alone), `${total(alone)} reads of ${alone.length} blocks`)
  t.alike(together, alone, 'the same blocks, as many times each')
  for (const key of writers) t.ok(bee.writers.has(key), 'every hinted writer looked up')
})

test('hinted writers: a tree with a block missing is looked up as autobee does', async (t) => {
  const { bee, writers } = await reopened(t, 300)
  const { core } = bee.system.bee
  Object.defineProperty(core, 'contiguousLength', { value: core.length - 1, configurable: true })

  const seen = []
  const filter = Autobee.prototype._filterHints
  Autobee.prototype._filterHints = function (hints) {
    seen.push(hints.size)
    return filter.call(this, hints)
  }
  t.teardown(() => {
    Autobee.prototype._filterHints = filter
  })

  bee.hintWakeup(hinted(writers))
  await bee.update()

  t.alike(seen, [writers.length], "autobee's lookups, every writer at once")
  for (const key of writers) t.ok(bee.writers.has(key), 'every hinted writer looked up')
})
