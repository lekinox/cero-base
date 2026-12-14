import b4a from 'b4a'

/**
 * Use Firebase for foreground notifications with `cero(ipc, { push: firebase(messaging()) })`.
 * The push worker handles notifications while the app is closed.
 *
 * @param {{ subscribeToTopic: (topic: string) => Promise<void>, unsubscribeFromTopic: (topic: string) => Promise<void>, onMessage: (fn: (message: object) => void) => () => void }} messaging
 * @returns {import('../rpc/client.js').Messaging}
 */
function firebase(messaging) {
  const heard = (fn) => (message) => {
    const { payload } = message?.data ?? {}
    if (payload) fn(b4a.from(payload, 'base64'))
  }
  return {
    subscribe: (topic) => messaging.subscribeToTopic(topic),
    unsubscribe: (topic) => messaging.unsubscribeFromTopic(topic),
    on: (event, fn) => messaging.onMessage(heard(fn))
  }
}

export { firebase }
