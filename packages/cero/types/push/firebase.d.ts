/**
 * `@react-native-firebase/messaging` as the messaging service `connect` takes for push: pass `messaging()`. Pushes to the app in
 * front; the push worker answers the ones the OS delivers while it is not.
 *
 * @param {{ subscribeToTopic: (topic: string) => Promise<void>, unsubscribeFromTopic: (topic: string) => Promise<void>, onMessage: (fn: (message: object) => void) => () => void }} messaging
 * @returns {import('../rpc/client.js').Messaging}
 */
declare function firebase(messaging: {
    subscribeToTopic: (topic: string) => Promise<void>;
    unsubscribeFromTopic: (topic: string) => Promise<void>;
    onMessage: (fn: (message: object) => void) => () => void;
}): import('../rpc/client.js').Messaging;
export { firebase };
