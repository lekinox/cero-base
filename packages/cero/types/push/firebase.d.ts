/**
 * Use Firebase for foreground notifications with `cero(ipc, { push: firebase(messaging()) })`.
 * The push worker handles notifications while the app is closed.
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
