import worker from 'expo-bare-kit/workers/worklets/main'
import { Paths } from 'expo-file-system'

// the worker's side of the app, a duplex stream once it runs
export async function getIPC() {
  const { ipc } = await worker.start()
  return ipc
}

// what the worker's store holds, asked before connecting: null, 'ready', 'recovering' or 'linking'.
// The question names the folder the store is in, in the app's documents.
export function peek(ipc) {
  const documents = Paths.document.uri.substring('file://'.length)
  const storage = Paths.join(documents, 'chat-mobile')
  return new Promise((resolve, reject) => {
    ipc.once('error', reject)
    ipc.once('data', (data) => {
      ipc.pause()
      ipc.off('error', reject)
      resolve(JSON.parse(String.fromCharCode(...data)))
    })
    ipc.write(new TextEncoder().encode(storage))
  })
}
