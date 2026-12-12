import b4a from 'b4a'

/**
 * `@react-native-firebase/messaging` as the messaging service `connect` takes for push: pass `messaging()`. Pushes to the app in
 * front; the push worker answers the ones the OS delivers while it is not.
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
