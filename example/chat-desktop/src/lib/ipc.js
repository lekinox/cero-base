import { Duplex } from 'streamx'

export function getIPC(path) {
  const { bridge } = window
  const stream = new Duplex({
    open(cb) {
      bridge.startWorker(path).then(() => cb(null), cb)
    },
    write(data, cb) {
      bridge.writeWorkerIPC(path, data).then(() => cb(null), cb)
    }
  })

  const listeners = [
    bridge.onWorkerIPC(path, (data) => stream.push(data)),
    bridge.onWorkerExit(path, () => stream.destroy(new Error('Chat worker stopped')))
  ]
  stream.once('close', () => listeners.forEach((off) => off()))
  return stream
}
