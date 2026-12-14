import worker from 'expo-bare-kit/workers/worklets/main'
import { Paths } from 'expo-file-system'

export async function getIPC() {
  const { ipc } = await worker.start()
  const documents = Paths.document.uri.substring('file://'.length)
  const storage = Paths.join(documents, 'chat-mobile')
  ipc.write(new TextEncoder().encode(storage))
  return ipc
}
