import process from 'process'
import Corestore from 'corestore'

// timers set and neither fired, cleared nor unref'd: each keeps its process alive
const running = new Map()
const { setTimeout: set, clearTimeout: clear } = globalThis
globalThis.setTimeout = (fn, ms, ...args) => {
  const timer = set(() => {
    running.delete(timer)
    fn(...args)
  }, ms)
  running.set(timer, ms)
  const unref = timer.unref.bind(timer)
  timer.unref = () => {
    running.delete(timer)
    return unref()
  }
  return timer
}
globalThis.clearTimeout = (timer) => {
  running.delete(timer)
  clear(timer)
}

// a network that opens and closes in its own process, and says which timers it leaves running
const { Network } = await import('../../src/network/index.js')
const [dir, bootstrap, mode] = process.argv.slice(-3)
const store = new Corestore(dir)
const network = new Network({ store, bootstrap: JSON.parse(bootstrap) })
await network.ready()
if (mode === 'flush') await network.flush({ timeout: 2000 })
await network.close()
await store.close()
console.log(JSON.stringify([...running.values()]))
